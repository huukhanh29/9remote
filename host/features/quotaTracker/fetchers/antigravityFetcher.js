// Antigravity CLI (`agy`) quota fetcher: supports the active account via
// `agy -p /usage` and isolated multi-account checks for ~/.gemini/agy-accounts
// without touching the OS keyring or switching active logins.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { promisify } from "node:util";
import {
  AGY_ACCOUNTS_SUBDIR,
  AGY_CLI_SUBDIR,
  AGY_ISOLATED_TIMEOUT_MS,
  SESSION_WINDOW_MINUTES,
  WEEKLY_WINDOW_MINUTES
} from "../constants.js";
import { clampPercent, makeResult, parseResetTimestamp, readJsonFile } from "../lib/quotaWindow.js";

const execFileAsync = promisify(execFile);
const AGY_USAGE_TIMEOUT_MS = 15_000;
const KEYRING_B64_PREFIX = "go-keyring-base64:";

function resolveAgyBin(home = homedir()) {
  const candidates = [
    process.env.AGY_BIN,
    join(home, ".local", "bin", "agy"),
    "/usr/local/bin/agy",
    "/opt/homebrew/bin/agy"
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return "agy";
}

function parseAgyReset(raw) {
  if (!raw || !raw.trim()) return null;
  const s = raw.trim();
  // "2026-11-28 20:34 +07" -> "2026-11-28T20:34:00+07:00"
  const m = s.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?::(\d{2}))?\s*([+-]\d{2})(?::?(\d{2}))?$/);
  if (m) {
    const iso = `${m[1]}T${m[2]}:${m[3] || "00"}${m[4]}:${m[5] || "00"}`;
    const ts = Date.parse(iso);
    if (!Number.isNaN(ts)) return ts;
  }
  return parseResetTimestamp(s);
}

function shortGroupName(group) {
  const g = group.toLowerCase();
  if (g.includes("argon")) return "Argon";
  if (g.includes("claude") || g.includes("gpt")) return "Claude/GPT";
  if (g.includes("gemini")) return "Gemini";
  return group.slice(0, 12);
}

export function parseAgyUsageOutput(stdout, activeModel = "") {
  const rows = [];
  for (const rawLine of String(stdout || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^quota:?$/i.test(line)) continue;
    const cols = line.includes("\t")
      ? line.split("\t").map((c) => c.trim())
      : line.split(/\s{2,}/);
    if (cols.length < 3) continue;
    const [group, label, value, resetStr] = cols;
    const pctMatch = value.match(/^(\d+(?:\.\d+)?)%$/);
    if (!pctMatch) continue; // skip "disabled" or non-percent rows
    const remainingPct = Number(pctMatch[1]);
    if (!Number.isFinite(remainingPct)) continue;
    const isFiveHour = /five\s*hour|5\s*h/i.test(label);
    const isWeekly = /week/i.test(label);
    rows.push({
      group,
      label,
      kind: isFiveHour ? "5h" : isWeekly ? "wk" : "other",
      usedPercent: clampPercent(100 - remainingPct),
      windowMinutes: isFiveHour ? SESSION_WINDOW_MINUTES : WEEKLY_WINDOW_MINUTES,
      resetsAt: parseAgyReset(resetStr)
    });
  }
  if (!rows.length) return null;

  const modelLower = String(activeModel || "").toLowerCase();
  const findRow = (groupRe, kind) =>
    rows.find((r) => groupRe.test(r.group) && r.kind === kind) || null;

  let primarySession = null;
  let primaryWeekly = null;

  if (modelLower.includes("claude") || modelLower.includes("gpt")) {
    primarySession = findRow(/claude|gpt/i, "5h");
    primaryWeekly = findRow(/claude|gpt/i, "wk");
  } else if (modelLower.includes("argon")) {
    primaryWeekly = findRow(/argon/i, "wk");
    primarySession = findRow(/argon/i, "5h") || findRow(/^gemini\s+models$/i, "5h");
  } else {
    primarySession = findRow(/^gemini\s+models$/i, "5h") || findRow(/gemini/i, "5h");
    primaryWeekly = findRow(/^gemini\s+models$/i, "wk") || findRow(/gemini/i, "wk");
  }

  const session = primarySession || primaryWeekly || rows[0];
  const weekly = primaryWeekly && primaryWeekly !== session ? primaryWeekly : null;

  const usedRefs = new Set([session, weekly].filter(Boolean));
  const buckets = rows
    .filter((r) => !usedRefs.has(r))
    .map((r) => ({
      name: `${shortGroupName(r.group)} ${r.kind === "5h" ? "5h" : "wk"}`,
      usedPercent: r.usedPercent,
      windowMinutes: r.windowMinutes,
      resetsAt: r.resetsAt
    }));

  return { session, weekly, buckets: buckets.length ? buckets : null };
}

export function decodeAgyAccountBlob(raw) {
  let text = String(raw || "").trim();
  if (!text) return null;
  if (text.startsWith(KEYRING_B64_PREFIX)) {
    text = Buffer.from(text.slice(KEYRING_B64_PREFIX.length), "base64").toString("utf-8");
  }
  const parsed = JSON.parse(text);
  let email = parsed?.id_token_email || null;
  if (!email && typeof parsed?.id_token === "string") {
    const parts = parsed.id_token.split(".");
    if (parts[1]) {
      try {
        const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf-8"));
        email = payload?.email || null;
      } catch {
        // Ignore malformed id_token
      }
    }
  }
  return {
    token: parsed?.token || null,
    authMethod: parsed?.auth_method || "consumer",
    email
  };
}

async function readSavedAgyAccount(storeDir, accountName) {
  const candidates = [
    join(storeDir, `${accountName}.keyring`),
    join(storeDir, `${accountName}.token`)
  ];
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    try {
      const decoded = decodeAgyAccountBlob(await readFile(filePath, "utf-8"));
      if (decoded?.token) return decoded;
    } catch {
      // Try next file format
    }
  }
  return null;
}

async function readIntendedEmail(storeDir, home = homedir()) {
  const intendedPath = join(storeDir, ".intended");
  try {
    const line = (await readFile(intendedPath, "utf-8")).trim();
    const parts = line.split(/\s+/);
    if (parts[1]) return parts[1];
  } catch {
    // Fall back to active oauth token file
  }
  const tokenFile = join(home, ...AGY_CLI_SUBDIR, "antigravity-oauth-token");
  try {
    const decoded = decodeAgyAccountBlob(await readFile(tokenFile, "utf-8"));
    return decoded?.email || null;
  } catch {
    return null;
  }
}

export async function listAntigravityAccounts(home = homedir()) {
  const storeDir = join(home, ...AGY_ACCOUNTS_SUBDIR);
  const intendedEmail = await readIntendedEmail(storeDir, home);
  const seenNames = new Set();

  try {
    const files = await readdir(storeDir);
    for (const f of files) {
      if (f.startsWith(".")) continue;
      if (f.endsWith(".keyring")) seenNames.add(f.slice(0, -8));
      else if (f.endsWith(".token")) seenNames.add(f.slice(0, -6));
    }
  } catch {
    // No saved multi-account store
  }

  const entries = [];
  for (const name of [...seenNames].sort()) {
    const decoded = await readSavedAgyAccount(storeDir, name);
    if (!decoded) continue;
    const email = decoded.email || (name.includes("@") ? name : null);
    const active = Boolean(intendedEmail && (email === intendedEmail || name === intendedEmail));
    entries.push({
      id: `agy:${name}`,
      group: "agy",
      tool: "agy",
      accountName: name,
      label: name,
      email,
      subtitle: email && email !== name ? `Antigravity · ${email}` : "Antigravity",
      active,
      available: true
    });
  }

  if (entries.length) {
    entries.sort((a, b) => Number(b.active) - Number(a.active) || a.label.localeCompare(b.label));
    return entries;
  }

  const agyBin = resolveAgyBin(home);
  if (existsSync(agyBin) || intendedEmail) {
    return [{
      id: "agy:default",
      group: "agy",
      tool: "agy",
      accountName: null,
      label: intendedEmail || "agy",
      email: intendedEmail,
      subtitle: "Antigravity (active)",
      active: true,
      available: true
    }];
  }
  return [];
}

function isSafeAccountName(name) {
  return typeof name === "string" && name.length > 0 && !/[\\/]/.test(name) && !name.includes("..");
}

// Check one saved agy account in a throwaway HOME with OS keyring disabled so active login is untouched.
export async function fetchAntigravityAccountQuota(accountName, { expectedEmail = null, home = homedir() } = {}) {
  if (!accountName) {
    return fetchAntigravityQuota();
  }
  if (!isSafeAccountName(accountName)) {
    return makeResult(`agy:${accountName}`, "error", "Invalid account name");
  }

  const storeDir = join(home, ...AGY_ACCOUNTS_SUBDIR);
  const saved = await readSavedAgyAccount(storeDir, accountName);
  if (!saved?.token) {
    return makeResult(`agy:${accountName}`, "unavailable", "Saved Antigravity token not found");
  }

  const agyBin = resolveAgyBin(home);
  const settings = await readJsonFile(join(home, ...AGY_CLI_SUBDIR, "settings.json"));
  const activeModel = settings?.model || "";
  const wantEmail = expectedEmail || saved.email || (accountName.includes("@") ? accountName : null);

  const isoDir = await mkdtemp(join(tmpdir(), "9remote-agy-quota-"));
  try {
    const cliDir = join(isoDir, ...AGY_CLI_SUBDIR);
    await mkdir(cliDir, { recursive: true, mode: 0o700 });
    const tokenPath = join(cliDir, "antigravity-oauth-token");
    await writeFile(
      tokenPath,
      JSON.stringify({ token: saved.token, auth_method: saved.authMethod || "consumer" }),
      { mode: 0o600 }
    );
    await chmod(tokenPath, 0o600);

    const env = {
      ...process.env,
      HOME: isoDir,
      NO_COLOR: "1",
      AGY_SWAP_HOOK_SKIP: "1",
      XDG_CONFIG_HOME: join(isoDir, ".config"),
      XDG_DATA_HOME: join(isoDir, ".local", "share")
    };

    if (process.platform === "darwin") {
      // agy also writes its token through the native Keychain API. With HOME pointing at isoDir, macOS looks for
      // isoDir/Library/Keychains/login.keychain-db and pops a "Keychain Not Found" dialog on every check. Give it a
      // throwaway empty, unlocked keychain there: the write lands in isoDir (removed below), the real one is untouched.
      const kcDir = join(isoDir, "Library", "Keychains");
      await mkdir(kcDir, { recursive: true, mode: 0o700 });
      const kcPath = join(kcDir, "login.keychain-db");
      const kcEnv = { ...process.env, HOME: isoDir };
      await execFileAsync("/usr/bin/security", ["create-keychain", "-p", "", kcPath], { timeout: 10_000, env: kcEnv })
        .then(() => execFileAsync("/usr/bin/security", ["set-keychain-settings", kcPath], { timeout: 10_000, env: kcEnv }))
        .catch(() => {});
      // Mask /usr/bin/security in child PATH so go-keyring cannot read or overwrite macOS Keychain.
      const fakeBin = join(isoDir, "bin");
      await mkdir(fakeBin, { recursive: true, mode: 0o700 });
      const stubPath = join(fakeBin, "security");
      await writeFile(stubPath, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      await chmod(stubPath, 0o755);
      env.PATH = `${fakeBin}:${env.PATH || "/usr/bin:/bin"}`;
    } else {
      // Point D-Bus away from the user session so Secret Service keyring is never touched.
      env.DBUS_SESSION_BUS_ADDRESS = "unix:path=/nonexistent";
    }

    const logFile = join(isoDir, "agy.log");
    const { stdout } = await execFileAsync(
      agyBin,
      ["-p", "/usage", "--output-format", "json", "--print-timeout", "20s", "--log-file", logFile],
      { timeout: AGY_ISOLATED_TIMEOUT_MS, env }
    );

    let gotEmail = null;
    try {
      const logText = await readFile(logFile, "utf-8");
      const matches = [...logText.matchAll(/authenticated successfully as ([^\s]+)/g)];
      if (matches.length) gotEmail = matches[matches.length - 1][1];
    } catch {
      // Log file optional
    }

    if (wantEmail && gotEmail && gotEmail.toLowerCase() !== wantEmail.toLowerCase()) {
      return makeResult(
        `agy:${accountName}`,
        "error",
        `Auth mismatch (got ${gotEmail}, expected ${wantEmail})`
      );
    }

    const payload = JSON.parse(stdout);
    const parsed = parseAgyUsageOutput(payload?.response || "", activeModel);
    if (!parsed) {
      const errText = payload?.error || payload?.status || "No quota data from agy";
      return makeResult(`agy:${accountName}`, "error", String(errText));
    }
    return {
      ...makeResult(`agy:${accountName}`, "ok", null, parsed),
      meta: gotEmail ? { email: gotEmail } : undefined
    };
  } catch (e) {
    if (e?.code === "ENOENT") {
      return makeResult(`agy:${accountName}`, "unavailable", "Antigravity CLI not installed");
    }
    return makeResult(`agy:${accountName}`, "error", e?.message || "agy isolated usage failed");
  } finally {
    await rm(isoDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function fetchAntigravityQuota() {
  const agyBin = resolveAgyBin();
  const settingsPath = join(homedir(), ...AGY_CLI_SUBDIR, "settings.json");
  const settings = await readJsonFile(settingsPath);
  const activeModel = settings?.model || "";

  try {
    const { stdout } = await execFileAsync(agyBin, ["-p", "/usage"], {
      timeout: AGY_USAGE_TIMEOUT_MS,
      env: { ...process.env, NO_COLOR: "1", AGY_SWAP_HOOK_SKIP: "1" }
    });
    const parsed = parseAgyUsageOutput(stdout, activeModel);
    if (!parsed) {
      return makeResult("antigravity", "unavailable", "No quota data from agy -p /usage");
    }
    return makeResult("antigravity", "ok", null, parsed);
  } catch (e) {
    if (e?.code === "ENOENT") {
      return makeResult("antigravity", "unavailable", "Antigravity CLI not installed");
    }
    return makeResult("antigravity", "error", e?.message || "agy usage failed");
  }
}
