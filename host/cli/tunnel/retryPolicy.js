// Retry pacing and "tunnel is down" alerting for the Cloudflare quick tunnel.
//
// trycloudflare answers 429 / error 1015 when account-less tunnels are requested too
// often, and every extra attempt prolongs the block — so those failures wait on a
// ladder (1, 2, 5, 10, 15 min) instead of the normal short retry. Other failures keep
// their normal pacing. Everything here is pure or takes its clock/spawn as a parameter.
import os from "os";
import fs from "fs";
import path from "path";
import { spawn } from "child_process";

export const RATE_LIMIT_STEPS_MS = [1, 2, 5, 10, 15].map((m) => m * 60_000);

/** cloudflared output / error text that means "Cloudflare is rate-limiting us". */
export function isCloudflareRateLimit(text) {
  return /\b429\b|\b1015\b|too many requests/i.test(String(text || ""));
}

/** Wait before retry after the n-th consecutive rate-limit failure (1-indexed, capped at 15 min). */
export function rateLimitDelayMs(streak) {
  const i = Math.min(Math.max(1, streak), RATE_LIMIT_STEPS_MS.length) - 1;
  return RATE_LIMIT_STEPS_MS[i];
}

/** Rate-limit streak tracker: delay for a failure, 0 streak after any non-limit failure or a ready tunnel. */
export function createRetryPacer() {
  let streak = 0;
  return {
    /** @returns {{delayMs:number, rateLimited:boolean}} */
    next(err, normalDelayMs) {
      if (isCloudflareRateLimit(err?.message || err)) {
        streak++;
        return { delayMs: Math.max(rateLimitDelayMs(streak), normalDelayMs), rateLimited: true };
      }
      streak = 0;
      return { delayMs: normalDelayMs, rateLimited: false };
    },
    reset() { streak = 0; },
    get streak() { return streak; },
  };
}

// --- alerting ---

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** One-line failure reason for the message; long token-like strings are masked. */
export function describeReason(err, rateLimited) {
  if (rateLimited) return "429 Cloudflare chặn tạm";
  const raw = String(err?.message || err || "không rõ").replace(/\s+/g, " ").replace(/[A-Za-z0-9_-]{32,}/g, "…");
  return clip(raw, 120);
}

const hhmm = (ms) => new Date(ms).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", hour12: false });

export function buildDownMessage({ host, port, reason, attempts, nextAt, downMin }) {
  return `Tunnel 9remote lỗi ${downMin} phút: máy ${host}, cổng ${port}. Lý do cuối: ${reason}. Đã thử ${attempts} lần, thử kế lúc ${hhmm(nextAt)}.`;
}

export function buildRecoveredMessage({ host, port, downMin }) {
  return `Tunnel 9remote đã hồi: máy ${host}, cổng ${port}, gián đoạn khoảng ${downMin} phút.`;
}

function onPath(bin, envPath = process.env.PATH || "") {
  return envPath.split(path.delimiter).filter(Boolean).some((d) => {
    try { fs.accessSync(path.join(d, bin), fs.constants.X_OK); return true; } catch { return false; }
  });
}

/** argv prefix of the alert command (message is appended as the last argv), or null. */
export function resolveAlertCommand(env = process.env) {
  const configured = (env.NREMOTE_ALERT_CMD || "").trim();
  if (configured) return configured.split(/\s+/);
  return onPath("tg-send", env.PATH) ? ["tg-send", "-m"] : null;
}

/** Fire-and-forget, no shell: the message is a single argv entry. */
export function runAlertCommand(message, env = process.env) {
  const argv = resolveAlertCommand(env);
  if (!argv) return false;
  try {
    const child = spawn(argv[0], [...argv.slice(1), message], { stdio: "ignore", shell: false });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch { return false; }
}

export function alertThresholdMs(env = process.env) {
  const min = Number(env.NREMOTE_TUNNEL_ALERT_MIN);
  return (Number.isFinite(min) && min > 0 ? min : 5) * 60_000;
}

/**
 * Tracks continuous "tunnel not ready". Alerts once after `thresholdMs` of failure and
 * once more on recovery. `now`, `setTimer`, `clearTimer` and `notify` are injectable.
 */
export function createTunnelWatch({
  thresholdMs = alertThresholdMs(),
  now = Date.now,
  setTimer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
  clearTimer = clearTimeout,
  notify = (m) => runAlertCommand(m),
  host = os.hostname(),
  port = process.env.NREMOTE_PORT || process.env.PORT || "2208",
} = {}) {
  let downSince = 0, attempts = 0, last = null, alerted = false, timer = null;

  const minutes = () => Math.max(1, Math.round((now() - downSince) / 60_000));
  const fire = () => {
    if (timer) { clearTimer(timer); timer = null; }
    if (!downSince || alerted) return;
    alerted = true;
    notify(buildDownMessage({ host, port, reason: last.reason, attempts, nextAt: last.nextAt, downMin: minutes() }));
  };

  return {
    onFailure({ err, rateLimited = false, delayMs = 0 }) {
      if (!downSince) {
        downSince = now(); attempts = 0; alerted = false;
        timer = setTimer(fire, thresholdMs);
      }
      attempts++;
      last = { reason: describeReason(err, rateLimited), nextAt: now() + delayMs };
      if (!alerted && now() - downSince >= thresholdMs) fire();
    },
    onReady() {
      if (timer) { clearTimer(timer); timer = null; }
      if (downSince && alerted) notify(buildRecoveredMessage({ host, port, downMin: minutes() }));
      downSince = 0; attempts = 0; alerted = false; last = null;
    },
    get state() { return { down: !!downSince, alerted, attempts }; },
  };
}

// Shared by the restart loop and the background reconnect loop: one outage, one alert.
export const tunnelPacer = createRetryPacer();
export const tunnelWatch = createTunnelWatch();
