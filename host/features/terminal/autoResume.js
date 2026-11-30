// Re-open the agent a tab was running after its PTY was recreated (daemon lost,
// machine rebooted). The respawned shell is empty; the conversation id the hooks
// reported is enough to type the agent's own resume line back in.
//
// Also: agy's hook reports no conversation id, so on Linux it is recovered from the
// presence lock file the running agy process holds open (see findAgyConversationId).
import fs from "fs";
import os from "os";
import path from "path";
import { resumeCommand } from "./agentHistory.js";
import { engineFromAgent } from "./conversationModes.js";
import { getConversation } from "./statusManager.js";
import { CLEAR_LINE } from "./sessionMode.js";
import { RESPAWN_RESUME_DELAY_MS } from "./constants.js";
import { createLogger } from "../../lib/logger.js";

const logger = createLogger("autoResume");

const SAFE_PATH_RE = /^[A-Za-z0-9._\-/]+$/;
const quoteArg = (p) => (SAFE_PATH_RE.test(p) ? p : `'${p.replace(/'/g, "'\\''")}'`);

export const autoResumeEnabled = (env = process.env) => env.NREMOTE_AUTO_RESUME !== "0";

/**
 * The Claude config dir (~/.claude, ~/.claude2, ...) whose projects/<cwd>/<id>.jsonl
 * holds this conversation, or null. ~/.claude wins when several have it.
 */
export function findClaudeConfigDir(id, home = os.homedir()) {
  let names;
  try { names = fs.readdirSync(home); } catch { return null; }
  const dirs = names.filter((n) => /^\.claude[A-Za-z0-9_-]*$/.test(n))
    .sort((a, b) => (a === ".claude" ? -1 : b === ".claude" ? 1 : a.localeCompare(b)));
  for (const name of dirs) {
    const projects = path.join(home, name, "projects");
    let cwds;
    try { cwds = fs.readdirSync(projects); } catch { continue; }
    for (const c of cwds) {
      if (fs.existsSync(path.join(projects, c, `${id}.jsonl`))) return path.join(home, name);
    }
  }
  return null;
}

/**
 * The line to type into a respawned shell, or null when nothing should be typed.
 * Claude: only when the transcript file exists, with CLAUDE_CONFIG_DIR=<dir> when it
 * lives outside ~/.claude (POSIX shells only — cmd/PowerShell can't take the prefix).
 */
export function buildAutoResumeLine(agent, id, { home = os.homedir(), platform = process.platform } = {}) {
  const engine = engineFromAgent(agent);
  if (!engine || !id) return null;
  const line = resumeCommand(engine, id, true);
  if (!line) return null;
  if (engine !== "claude") return line;
  const dir = findClaudeConfigDir(id, home);
  if (!dir) return null;
  if (dir === path.join(home, ".claude") || platform === "win32") return line;
  return `CLAUDE_CONFIG_DIR=${quoteArg(dir)} ${line}`;
}

/**
 * Call right after a tab's PTY was recreated. `send(data)` types into it. Once per call;
 * agents that run in the chat UI (`*-ui`) own their own CLI and are left alone.
 * Returns the line scheduled, or null.
 */
export function scheduleAutoResume(sessionId, session, send, { delayMs = RESPAWN_RESUME_DELAY_MS, env = process.env } = {}) {
  if (!autoResumeEnabled(env)) return null;
  const conv = getConversation(sessionId);
  if (!conv?.id || conv.agent?.endsWith("-ui")) return null;
  const line = buildAutoResumeLine(conv.agent, conv.id);
  if (!line) return null;
  logger.info(`[terminal] auto-resume ${conv.agent} ${conv.id} in ${sessionId}`);
  console.log(`[terminal] auto-resume ${conv.agent} ${conv.id} in ${sessionId}`);
  setTimeout(() => send(`${CLEAR_LINE}${line}\r`), delayMs);
  return line;
}

// --- agy conversation id from its presence lock (Linux only) ---
// agy keeps ~/.gemini/antigravity-cli/presence/<uuid>.lock open while a conversation
// runs. The hook doesn't carry the id, but /proc shows which lock the tab's agy holds.
// /proc doesn't exist on macOS/Windows → returns null there.
const PRESENCE_LOCK_RE = /\/antigravity-cli\/presence\/([0-9a-fA-F-]{36})\.lock$/;

export function uuidFromPresenceLinks(links) {
  for (const l of links) {
    const m = PRESENCE_LOCK_RE.exec(l);
    if (m) return m[1].toLowerCase();
  }
  return null;
}

const readSafe = (p) => { try { return fs.readFileSync(p); } catch { return null; } };

function procInfo(procRoot, pid) {
  const stat = readSafe(path.join(procRoot, pid, "stat"))?.toString();
  if (!stat) return null;
  // comm may contain spaces/parens: split after the last ")"
  const close = stat.lastIndexOf(")");
  const comm = stat.slice(stat.indexOf("(") + 1, close);
  const ppid = stat.slice(close + 2).split(" ")[1];
  return { pid, comm, ppid };
}

/**
 * uuid of the conversation the `agy` process of tab `tab` is running, or null.
 * `procRoot` is injectable for tests.
 */
export function findAgyConversationId(tab, { procRoot = "/proc", platform = process.platform } = {}) {
  if (platform !== "linux" || !tab) return null;
  let pids;
  try { pids = fs.readdirSync(procRoot).filter((n) => /^\d+$/.test(n)); } catch { return null; }
  const procs = new Map();
  for (const pid of pids) {
    const info = procInfo(procRoot, pid);
    if (info) procs.set(pid, info);
  }
  const wanted = Buffer.from(`NINE_REMOTE_SESSION_ID=${tab}`);
  const roots = [];
  for (const [pid, info] of procs) {
    if (info.comm !== "agy") continue;
    const env = readSafe(path.join(procRoot, pid, "environ"));
    if (!env) continue;
    if (env.toString("latin1").split("\0").some((kv) => kv === wanted.toString("latin1"))) roots.push(pid);
  }
  for (const root of roots) {
    const family = [root];
    for (let i = 0; i < family.length; i++) {
      for (const [pid, info] of procs) if (info.ppid === family[i] && !family.includes(pid)) family.push(pid);
    }
    for (const pid of family) {
      let fds;
      try { fds = fs.readdirSync(path.join(procRoot, pid, "fd")); } catch { continue; }
      const links = [];
      for (const fd of fds) {
        try { links.push(fs.readlinkSync(path.join(procRoot, pid, "fd", fd))); } catch {}
      }
      const id = uuidFromPresenceLinks(links);
      if (id) return id;
    }
  }
  return null;
}
