// Antigravity (`agy`) session account swapper & PTY quota watcher (Linux & macOS).
// Selects the healthiest saved account via isolated checks (never touching active keyring),
// gracefully exits the current agy process in a 9Remote PTY tab, switches account once,
// and resumes the same conversation (with transcript fallback if cross-account resume exits early).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  AGY_SWAP_AUTO_COOLDOWN_MS,
  AGY_SWAP_DEFAULT_PROMPT,
  AGY_SWAP_EXIT_TIMEOUT_MS,
  AGY_SWAP_FALLBACK_CHECK_MS,
  AGY_SWAP_MIN_REMAINING_PCT,
  AGY_SWAP_RING_MAX_CHARS,
  AGY_SWAP_SHELL_SETTLE_MS
} from "./constants.js";
import { listAntigravityAccounts } from "./fetchers/antigravityFetcher.js";
import { checkQuotaAccounts, clearAccountQuotaCache } from "./accountRegistry.js";
import * as daemonClient from "../terminal/ptyDaemonClient.js";
import { findAgyConversationId, uuidFromPresenceLinks } from "../terminal/autoResume.js";
import { getConversation, getSessionAgent } from "../terminal/statusManager.js";
import { CLEAR_LINE } from "../terminal/sessionMode.js";
import { readSettings, writeSettings } from "../../lib/settings.js";
import { createLogger } from "../../lib/logger.js";

const execFileAsync = promisify(execFile);
const logger = createLogger("agySwapper");

const ANSI_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\))/g;
const UUID_RE = /^[0-9a-fA-F-]{36}$/;

// Match authentic agy/Google API quota exhaustion banners — never casual user prose.
const QUOTA_EXHAUSTED_PATTERNS = [
  /RESOURCE_EXHAUSTED[^\n]{0,160}(?:429|quota|Resets in|capacity)/i,
  /You have exhausted your capacity on this model/i,
  /Model quota limit exceeded/i,
  /Quota exceeded for quota metric/i,
  /Your quota will reset after/i
];

const inFlightSwaps = new Map();
const lastAutoSwapAt = new Map();
const ptyRings = new Map();

export function stripAnsi(text) {
  return String(text || "").replace(ANSI_RE, "");
}

export function isAgyQuotaExhaustedText(text) {
  const clean = stripAnsi(text);
  return QUOTA_EXHAUSTED_PATTERNS.some((re) => re.test(clean));
}

export function shellSingleQuote(value) {
  return `'${String(value ?? "").replace(/'/g, "'\\''")}'`;
}

export function computeRemainingPct(quotaResult) {
  if (!quotaResult || quotaResult.status !== "ok") return -1;
  const candidates = [];
  if (typeof quotaResult.session?.usedPercent === "number") {
    candidates.push(100 - quotaResult.session.usedPercent);
  }
  if (typeof quotaResult.weekly?.usedPercent === "number") {
    candidates.push(100 - quotaResult.weekly.usedPercent);
  }
  if (!candidates.length) return -1;
  return Math.max(0, Math.min(100, Math.round(Math.min(...candidates))));
}

function earliestResetMs(quotaResult) {
  const times = [quotaResult?.session?.resetsAt, quotaResult?.weekly?.resetsAt]
    .filter((t) => typeof t === "number" && Number.isFinite(t) && t > 0);
  return times.length ? Math.min(...times) : null;
}

export function pickBestAgyCandidate(
  accounts,
  quotaMap,
  { excludeCurrent = true, minRemainingPct = AGY_SWAP_MIN_REMAINING_PCT } = {}
) {
  let best = null;
  let nextResetAt = null;

  for (const acc of accounts || []) {
    if (acc.group !== "agy" || !acc.accountName) continue;
    const q = quotaMap?.[acc.id];
    const reset = earliestResetMs(q);
    if (reset && (nextResetAt === null || reset < nextResetAt)) {
      nextResetAt = reset;
    }
    if (excludeCurrent && acc.active) continue;
    const remainingPct = computeRemainingPct(q);
    if (remainingPct < minRemainingPct) continue;
    if (!best || remainingPct > best.remainingPct) {
      best = { account: acc, remainingPct, quota: q };
    }
  }

  return { chosen: best, nextResetAt };
}

export function buildAgyResumeCommand({ conversationId = null, prompt = AGY_SWAP_DEFAULT_PROMPT, noPrompt = false } = {}) {
  const safeId = conversationId && UUID_RE.test(conversationId) ? conversationId : null;
  const parts = ["agy", "--dangerously-skip-permissions"];
  if (safeId) parts.push("-r", safeId);
  if (!noPrompt) {
    const msg = String(prompt || AGY_SWAP_DEFAULT_PROMPT).trim() || AGY_SWAP_DEFAULT_PROMPT;
    parts.push("-i", shellSingleQuote(msg));
  }
  return parts.join(" ");
}

export function buildAgyFallbackCommand({ conversationId, prompt = AGY_SWAP_DEFAULT_PROMPT, noPrompt = false, home = homedir() } = {}) {
  const safeId = conversationId && UUID_RE.test(conversationId) ? conversationId : null;
  const basePrompt = noPrompt
    ? "Chỉ đọc nhanh để nắm ngữ cảnh rồi báo ngắn gọn 1 câu là đã đổi tài khoản xong và sẵn sàng."
    : (String(prompt || AGY_SWAP_DEFAULT_PROMPT).trim() || AGY_SWAP_DEFAULT_PROMPT);
  const transcriptPath = safeId
    ? join(home, ".gemini", "antigravity-cli", "brain", safeId, ".system_generated", "logs", "transcript.jsonl")
    : null;
  const msg = transcriptPath
    ? `Phiên cũ (${safeId}) không nối trực tiếp được sau khi đổi tài khoản agy. Hãy đọc nhanh 40 dòng cuối của ${transcriptPath} và kiểm git status/log để nắm ngữ cảnh, rồi làm tiếp: ${basePrompt}`
    : basePrompt;
  return `agy --dangerously-skip-permissions -i ${shellSingleQuote(msg)}`;
}

export function getAutoSwapEnabled() {
  const settings = readSettings();
  return settings.agyAutoSwap !== false;
}

export function setAutoSwapEnabled(enabled) {
  const val = Boolean(enabled);
  writeSettings({ agyAutoSwap: val });
  return val;
}

function resolveAgyAccountBin(home = homedir()) {
  const candidates = [
    process.env.AGY_ACCOUNT_BIN,
    join(home, ".local", "bin", "agy-account"),
    join(home, "VNPT", "kb", "tu-dong", "bin", "agy-account")
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return "agy-account";
}

function pidAlive(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function listProcessTable() {
  const { stdout } = await execFileAsync("ps", ["-eo", "pid=,ppid=,comm="], { timeout: 4_000 });
  const rows = [];
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!m) continue;
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), comm: m[3].trim() });
  }
  return rows;
}

async function findShellPidForSession(sessionId) {
  if (!sessionId || !daemonClient.isConnected()) return null;
  try {
    const list = await daemonClient.listSessions();
    const match = (list || []).find((s) => s.id === sessionId);
    return Number.isInteger(match?.pid) ? match.pid : null;
  } catch {
    return null;
  }
}

export async function findAgyPidUnderShell(shellPid) {
  if (!shellPid) return null;
  try {
    const table = await listProcessTable();
    const byParent = new Map();
    for (const row of table) {
      if (!byParent.has(row.ppid)) byParent.set(row.ppid, []);
      byParent.get(row.ppid).push(row);
    }
    const queue = [shellPid];
    const visited = new Set([shellPid]);
    while (queue.length) {
      const cur = queue.shift();
      for (const child of byParent.get(cur) || []) {
        if (visited.has(child.pid)) continue;
        visited.add(child.pid);
        const base = child.comm.split("/").pop();
        if (base === "agy") return child.pid;
        queue.push(child.pid);
      }
    }
  } catch {
    // Ignore ps failure
  }
  return null;
}

async function findAgyConversationViaLsof(agyPid) {
  if (!agyPid || process.platform !== "darwin") return null;
  try {
    const { stdout } = await execFileAsync("lsof", ["-Fn", "-p", String(agyPid)], { timeout: 4_000 });
    const links = String(stdout || "")
      .split(/\r?\n/)
      .filter((l) => l.startsWith("n"))
      .map((l) => l.slice(1));
    return uuidFromPresenceLinks(links);
  } catch {
    return null;
  }
}

async function resolveConversationId(sessionId, agyPid, explicitId = null) {
  if (explicitId && UUID_RE.test(explicitId)) return explicitId;
  const fromStatus = getConversation(sessionId)?.id;
  if (fromStatus && UUID_RE.test(fromStatus)) return fromStatus;
  if (process.platform === "linux") {
    const fromProc = findAgyConversationId(sessionId);
    if (fromProc) return fromProc;
  }
  if (process.platform === "darwin" && agyPid) {
    const fromLsof = await findAgyConversationViaLsof(agyPid);
    if (fromLsof) return fromLsof;
  }
  return null;
}

async function stopAgyProcess(sessionId, agyPid) {
  if (agyPid && pidAlive(agyPid)) {
    try { process.kill(agyPid, "SIGTERM"); } catch {}
    const deadline = Date.now() + AGY_SWAP_EXIT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (!pidAlive(agyPid)) return true;
      await new Promise((r) => setTimeout(r, 250));
    }
    if (pidAlive(agyPid)) {
      try { process.kill(agyPid, "SIGKILL"); } catch {}
      await new Promise((r) => setTimeout(r, 300));
    }
    return !pidAlive(agyPid);
  }

  // Fallback when agy PID could not be resolved: send Ctrl+C twice to exit TUI cleanly.
  if (daemonClient.isConnected()) {
    daemonClient.sendInput(sessionId, "\x03");
    await new Promise((r) => setTimeout(r, 250));
    daemonClient.sendInput(sessionId, "\x03");
    await new Promise((r) => setTimeout(r, 900));
  }
  return true;
}

export async function switchAccountViaCli(accountName, home = homedir()) {
  const bin = resolveAgyAccountBin(home);
  const env = {
    ...process.env,
    PATH: `${join(home, ".local", "bin")}:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || "/usr/bin:/bin"}`
  };
  await execFileAsync(bin, ["use", accountName, "--force"], { timeout: 15_000, env });
  const { stdout } = await execFileAsync(bin, ["current"], { timeout: 8_000, env });
  return String(stdout || "").trim();
}

export async function selectBestAgyAccount({
  targetAccount = null,
  excludeCurrent = true,
  minRemainingPct = AGY_SWAP_MIN_REMAINING_PCT,
  home = homedir()
} = {}) {
  const accounts = await listAntigravityAccounts(home);
  const current = accounts.find((a) => a.active) || null;

  if (targetAccount) {
    const match = accounts.find(
      (a) => a.accountName === targetAccount || a.email === targetAccount || a.id === targetAccount
    );
    if (!match || !match.accountName) {
      return { ok: false, error: `Antigravity account not found: ${targetAccount}`, current };
    }
    return { ok: true, chosen: { account: match, remainingPct: null, quota: null }, current };
  }

  const saved = accounts.filter((a) => a.accountName);
  if (!saved.length) {
    return { ok: false, error: "No saved Antigravity accounts found", current };
  }

  const checkIds = saved
    .filter((a) => !(excludeCurrent && a.active))
    .map((a) => a.id);
  if (!checkIds.length) {
    return { ok: false, error: "No other Antigravity account available to switch to", current };
  }

  const { results } = await checkQuotaAccounts({ ids: checkIds, force: true, home });
  const { chosen, nextResetAt } = pickBestAgyCandidate(saved, results, { excludeCurrent, minRemainingPct });
  if (!chosen) {
    return {
      ok: false,
      error: `All other Antigravity accounts are below ${minRemainingPct}% quota`,
      nextResetAt,
      current
    };
  }
  return { ok: true, chosen, nextResetAt, current };
}

export async function swapAgySession({
  sessionId,
  conversationId = null,
  targetAccount = null,
  prompt = AGY_SWAP_DEFAULT_PROMPT,
  noPrompt = false,
  reason = "manual",
  excludeCurrent = true,
  minRemainingPct = AGY_SWAP_MIN_REMAINING_PCT,
  delayMs = 0
} = {}) {
  if (!sessionId || typeof sessionId !== "string") {
    return { success: false, error: "sessionId is required" };
  }
  if (!daemonClient.isConnected()) {
    return { success: false, error: "PTY daemon is not connected" };
  }
  if (inFlightSwaps.has(sessionId)) {
    return { success: false, error: "A swap is already in progress for this session" };
  }

  const run = async () => {
    const shellPid = await findShellPidForSession(sessionId);
    if (!shellPid) {
      return { success: false, error: `Session not found in PTY daemon: ${sessionId}` };
    }
    const agyPid = await findAgyPidUnderShell(shellPid);
    const resolvedConvId = await resolveConversationId(sessionId, agyPid, conversationId);

    // Measure & pick target account BEFORE closing agy so an all-exhausted state never kills a live session.
    const pick = await selectBestAgyAccount({ targetAccount, excludeCurrent, minRemainingPct });
    if (!pick.ok) {
      return {
        success: false,
        error: pick.error,
        nextResetAt: pick.nextResetAt || null,
        from: pick.current?.email || pick.current?.accountName || null
      };
    }

    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }

    const latestAgyPid = (await findAgyPidUnderShell(shellPid)) || agyPid;
    logger.info(
      `[agySwap] session=${sessionId} reason=${reason} from=${pick.current?.accountName || "?"} to=${pick.chosen.account.accountName} conv=${resolvedConvId || "none"}`
    );

    await stopAgyProcess(sessionId, latestAgyPid);
    await new Promise((r) => setTimeout(r, AGY_SWAP_SHELL_SETTLE_MS));

    let switchedEmail;
    try {
      switchedEmail = await switchAccountViaCli(pick.chosen.account.accountName);
    } catch (e) {
      return { success: false, error: `Failed to switch account: ${e?.message || String(e)}` };
    }

    clearAccountQuotaCache();
    ptyRings.delete(sessionId);

    const resumeCmd = buildAgyResumeCommand({ conversationId: resolvedConvId, prompt, noPrompt });
    daemonClient.sendInput(sessionId, `${CLEAR_LINE}${resumeCmd}\r`);

    // Watchdog: if cross-account --resume exits early, relaunch a fresh agy reading the old transcript.
    if (resolvedConvId) {
      setTimeout(async () => {
        try {
          const alivePid = await findAgyPidUnderShell(shellPid);
          if (alivePid) return;
          logger.warn(`[agySwap] resume exited early for ${sessionId} (${resolvedConvId}), launching transcript fallback`);
          const fbCmd = buildAgyFallbackCommand({ conversationId: resolvedConvId, prompt, noPrompt });
          daemonClient.sendInput(sessionId, `${CLEAR_LINE}${fbCmd}\r`);
        } catch {
          // Best-effort fallback
        }
      }, AGY_SWAP_FALLBACK_CHECK_MS).unref?.();
    }

    return {
      success: true,
      sessionId,
      conversationId: resolvedConvId,
      from: pick.current?.email || pick.current?.accountName || null,
      to: switchedEmail || pick.chosen.account.email || pick.chosen.account.accountName,
      remainingPct: pick.chosen.remainingPct,
      command: resumeCmd
    };
  };

  const promise = run().finally(() => {
    inFlightSwaps.delete(sessionId);
  });
  inFlightSwaps.set(sessionId, promise);
  return promise;
}

export function observeAgyPtyOutput(sessionId, rawBuffer) {
  if (!sessionId || !rawBuffer || !getAutoSwapEnabled()) return;
  if (inFlightSwaps.has(sessionId)) return;

  const agent = getSessionAgent(sessionId);
  if (agent !== "antigravity" && agent !== "agy") return;

  const lastAt = lastAutoSwapAt.get(sessionId) || 0;
  if (Date.now() - lastAt < AGY_SWAP_AUTO_COOLDOWN_MS) return;

  const chunk = Buffer.isBuffer(rawBuffer) ? rawBuffer.toString("utf8") : String(rawBuffer);
  const next = ((ptyRings.get(sessionId) || "") + stripAnsi(chunk)).slice(-AGY_SWAP_RING_MAX_CHARS);
  ptyRings.set(sessionId, next);

  if (!isAgyQuotaExhaustedText(next)) return;

  lastAutoSwapAt.set(sessionId, Date.now());
  ptyRings.delete(sessionId);
  logger.warn(`[agySwap] auto-detected quota exhaustion in ${sessionId}, triggering account swap`);

  swapAgySession({
    sessionId,
    reason: "auto-pty-quota",
    excludeCurrent: true,
    delayMs: 800
  })
    .then((res) => {
      if (res.success) {
        logger.info(`[agySwap] auto-swapped ${sessionId}: ${res.from} -> ${res.to}`);
      } else {
        logger.warn(`[agySwap] auto-swap skipped/failed for ${sessionId}: ${res.error}`);
      }
    })
    .catch((e) => {
      logger.warn(`[agySwap] auto-swap error for ${sessionId}: ${e?.message || e}`);
    });
}

// Make a saved agy account the active login without touching any terminal session (UI "Switch" button).
export async function useAgyAccount(targetAccount, home = homedir()) {
  const accounts = await listAntigravityAccounts(home);
  const match = accounts.find(
    (a) => a.accountName === targetAccount || a.email === targetAccount || a.id === targetAccount
  );
  if (!match?.accountName) {
    return { success: false, error: `Antigravity account not found: ${targetAccount}` };
  }
  const from = accounts.find((a) => a.active);
  const to = await switchAccountViaCli(match.accountName, home);
  clearAccountQuotaCache();
  return { success: true, from: from?.email || from?.accountName || null, to: to || match.email || match.accountName };
}
