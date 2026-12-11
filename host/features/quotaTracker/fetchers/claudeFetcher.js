// Claude Code quota (Pro/Max OAuth): supports default (~/.claude) and
// numbered profiles (~/.claude2, ...) without ever switching active logins.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { promisify } from "node:util";
import {
  CLAUDE_CLI_USAGE_TIMEOUT_MS,
  CLAUDE_KEYCHAIN_SERVICE,
  CLAUDE_OAUTH_BETA_HEADER,
  CLAUDE_OAUTH_USAGE_URL,
  CLAUDE_PROFILE_DIR_PATTERN,
  CLAUDE_USER_AGENT,
  SESSION_WINDOW_MINUTES,
  WEEKLY_WINDOW_MINUTES
} from "../constants.js";
import { clampPercent, fetchJson, makeResult, parseResetTimestamp, readJsonFile } from "../lib/quotaWindow.js";

const execFileAsync = promisify(execFile);

export function defaultClaudeConfigDir(home = homedir()) {
  return process.env.CLAUDE_CONFIG_DIR || join(home, ".claude");
}

// Claude Code hashes custom CLAUDE_CONFIG_DIR into the macOS Keychain service name.
export function computeClaudeKeychainService(configDir, home = homedir()) {
  const normalized = resolve(configDir);
  const defaultDir = resolve(join(home, ".claude"));
  if (normalized === defaultDir) return CLAUDE_KEYCHAIN_SERVICE;
  const suffix = createHash("sha256").update(normalized).digest("hex").slice(0, 8);
  return `${CLAUDE_KEYCHAIN_SERVICE}-${suffix}`;
}

function credentialsPathFor(configDir) {
  return join(configDir, ".credentials.json");
}

// Default profile keeps oauthAccount in ~/.claude.json; custom profiles keep it in <configDir>/.claude.json.
function accountMetaPathFor(configDir, home = homedir()) {
  const normalized = resolve(configDir);
  const defaultDir = resolve(join(home, ".claude"));
  return normalized === defaultDir ? join(home, ".claude.json") : join(normalized, ".claude.json");
}

async function readKeychainOAuth(configDir, home = homedir()) {
  if (process.platform !== "darwin") return null;
  const service = computeClaudeKeychainService(configDir, home);
  try {
    const { stdout } = await execFileAsync("security", [
      "find-generic-password", "-s", service, "-w"
    ]);
    return JSON.parse(stdout)?.claudeAiOauth ?? null;
  } catch {
    return null;
  }
}

async function readOAuth(configDir, home = homedir()) {
  const oauth = (await readJsonFile(credentialsPathFor(configDir)))?.claudeAiOauth
    ?? await readKeychainOAuth(configDir, home);
  if (oauth?.accessToken) {
    return {
      token: oauth.accessToken,
      hasCredentials: true,
      subscriptionType: oauth.subscriptionType || null,
      rateLimitTier: oauth.rateLimitTier || null
    };
  }
  return {
    token: null,
    hasCredentials: Boolean(oauth),
    subscriptionType: oauth?.subscriptionType || null,
    rateLimitTier: oauth?.rateLimitTier || null
  };
}

function mapWindow(raw, windowMinutes) {
  if (!raw || typeof raw !== "object") return null;
  const used = typeof raw.utilization === "number" ? raw.utilization : raw.used_percentage;
  if (typeof used !== "number" || !Number.isFinite(used)) return null;
  return {
    usedPercent: clampPercent(used),
    windowMinutes,
    resetsAt: parseResetTimestamp(raw.resets_at)
  };
}

function resolveClaudeBin(home = homedir()) {
  const candidates = [
    process.env.CLAUDE_BIN,
    join(home, ".local", "bin", "claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    "/usr/bin/claude"
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return "claude";
}

export function parseClaudeCliUsageOutput(stdout) {
  const text = String(stdout || "");
  const sessionMatch = text.match(/Current session[^:]*:\s*(\d+)%\s*used(?:\s*[·•-]\s*resets\s+([^\r\n]+))?/i);
  const weeklyMatch = text.match(/Current week\s*\(all models\)[^:]*:\s*(\d+)%\s*used(?:\s*[·•-]\s*resets\s+([^\r\n]+))?/i);
  if (!sessionMatch && !weeklyMatch) return null;
  const toWin = (m, mins) => m ? {
    usedPercent: clampPercent(Number(m[1])),
    windowMinutes: mins,
    resetsAt: m[2] ? parseResetTimestamp(m[2].trim()) : null,
    resetText: m[2]?.trim() || null
  } : null;
  return {
    session: toWin(sessionMatch, SESSION_WINDOW_MINUTES),
    weekly: toWin(weeklyMatch, WEEKLY_WINDOW_MINUTES)
  };
}

// Fallback when stored OAuth accessToken expired: runs isolated CLAUDE_CONFIG_DIR without switching login.
async function fetchViaClaudeCli(configDir, home = homedir()) {
  const bin = resolveClaudeBin(home);
  const env = { ...process.env, NO_COLOR: "1", CLAUDE_CONFIG_DIR: configDir };
  delete env.ANTHROPIC_BASE_URL;
  delete env.ANTHROPIC_AUTH_TOKEN;
  const { stdout } = await execFileAsync(bin, ["-p", "/usage"], {
    timeout: CLAUDE_CLI_USAGE_TIMEOUT_MS,
    cwd: "/tmp",
    env
  });
  return parseClaudeCliUsageOutput(stdout);
}

export async function listClaudeProfiles(home = homedir()) {
  const entries = [];
  const candidates = [{ tool: "claude", id: "claude:default", configDir: join(home, ".claude"), active: true }];
  try {
    const names = await readdir(home);
    const numbered = names
      .filter((n) => CLAUDE_PROFILE_DIR_PATTERN.test(n))
      .sort((a, b) => Number(a.slice(7)) - Number(b.slice(7)));
    for (const dirName of numbered) {
      const tool = dirName.slice(1);
      candidates.push({ tool, id: `claude:${tool}`, configDir: join(home, dirName), active: false });
    }
  } catch {
    // Ignore unreadable home directory
  }

  for (const c of candidates) {
    const hasDir = existsSync(c.configDir);
    const metaDoc = await readJsonFile(accountMetaPathFor(c.configDir, home));
    const email = metaDoc?.oauthAccount?.emailAddress || null;
    const credDoc = await readJsonFile(credentialsPathFor(c.configDir));
    const sub = credDoc?.claudeAiOauth?.subscriptionType || null;
    if (!hasDir && !email && !credDoc) continue;
    entries.push({
      id: c.id,
      group: "claude",
      tool: c.tool,
      label: c.tool,
      email,
      subtitle: [email, sub].filter(Boolean).join(" · ") || c.configDir.replace(home, "~"),
      configDir: c.configDir,
      active: c.active,
      available: true
    });
  }
  return entries;
}

export async function fetchClaudeProfileQuota(configDir = defaultClaudeConfigDir(), { providerId = "claude", home = homedir() } = {}) {
  const { token, hasCredentials, subscriptionType } = await readOAuth(configDir, home);
  if (!token) {
    if (!hasCredentials) {
      return makeResult(providerId, "unavailable", "Not signed in to Claude Code");
    }
    try {
      const cliParsed = await fetchViaClaudeCli(configDir, home);
      if (cliParsed) return makeResult(providerId, "ok", null, cliParsed);
    } catch {
      // Fall through to credential refresh hint
    }
    return makeResult(providerId, "error", "Claude credentials need refresh — run claude once");
  }

  try {
    const data = await fetchJson(CLAUDE_OAUTH_USAGE_URL, {
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-beta": CLAUDE_OAUTH_BETA_HEADER,
        "User-Agent": CLAUDE_USER_AGENT
      }
    });
    const buckets = [];
    const sonnet = mapWindow(data.seven_day_sonnet, WEEKLY_WINDOW_MINUTES);
    if (sonnet) buckets.push({ name: "Sonnet 7d", ...sonnet });
    const opus = mapWindow(data.seven_day_opus, WEEKLY_WINDOW_MINUTES);
    if (opus) buckets.push({ name: "Opus 7d", ...opus });
    return {
      ...makeResult(providerId, "ok", null, {
        session: mapWindow(data.five_hour, SESSION_WINDOW_MINUTES),
        weekly: mapWindow(data.seven_day, WEEKLY_WINDOW_MINUTES),
        buckets: buckets.length ? buckets : null
      }),
      meta: subscriptionType ? { plan: subscriptionType } : undefined
    };
  } catch (e) {
    if (/HTTP 401/.test(e?.message || "")) {
      try {
        const cliParsed = await fetchViaClaudeCli(configDir, home);
        if (cliParsed) return makeResult(providerId, "ok", null, cliParsed);
      } catch {
        // Keep original 401 error
      }
    }
    return makeResult(providerId, "error", e?.message || "Claude quota fetch failed");
  }
}

export async function fetchClaudeQuota() {
  return fetchClaudeProfileQuota(defaultClaudeConfigDir(), { providerId: "claude" });
}
