import test from "node:test";
import assert from "node:assert/strict";
import {
  isCloudflareRateLimit, rateLimitDelayMs, createRetryPacer, createTunnelWatch,
  describeReason, buildDownMessage, resolveAlertCommand, alertThresholdMs,
} from "../cli/tunnel/retryPolicy.js";
import { computeDelay } from "../cli/utils/backoff.js";

const MIN = 60_000;

test("429 / 1015 / Too Many Requests are rate limits, other errors are not", () => {
  assert.ok(isCloudflareRateLimit("failed to request quick Tunnel ... status_code=429 Too Many Requests"));
  assert.ok(isCloudflareRateLimit("error code: 1015"));
  assert.ok(isCloudflareRateLimit(new Error("x").message + " too many requests"));
  assert.ok(!isCloudflareRateLimit("Quick tunnel timed out after 90s"));
  assert.ok(!isCloudflareRateLimit("port 14290 refused"));
  assert.ok(!isCloudflareRateLimit(""));
  assert.ok(!isCloudflareRateLimit(undefined));
});

test("rate-limit ladder is 1,2,5,10,15 min and stays at 15", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 40].map(rateLimitDelayMs), [1, 2, 5, 10, 15, 15, 15].map((m) => m * MIN));
  assert.equal(rateLimitDelayMs(0), MIN);
});

test("pacer climbs the ladder on 429, keeps normal delay otherwise, resets", () => {
  const p = createRetryPacer();
  const rl = new Error("exited output: status_code=429");
  assert.deepEqual(p.next(rl, 5000), { delayMs: MIN, rateLimited: true });
  assert.equal(p.next(rl, 5000).delayMs, 2 * MIN);
  assert.deepEqual(p.next(new Error("boom"), 5000), { delayMs: 5000, rateLimited: false });
  assert.equal(p.next(rl, 5000).delayMs, MIN, "streak restarted after a different error");
  p.next(rl, 5000); p.reset();
  assert.equal(p.next(rl, 5000).delayMs, MIN);
});

test("pacer never waits less than the normal backoff", () => {
  const p = createRetryPacer();
  assert.equal(p.next(new Error("429"), computeDelay({ strategy: "exp", baseMs: 60000, maxMs: 900000 }, 5)).delayMs, 15 * MIN);
});

function makeWatch(extra = {}) {
  let t = 1_000_000; const sent = []; const timers = [];
  const watch = createTunnelWatch({
    thresholdMs: 5 * MIN, now: () => t, host: "may-a", port: "2208",
    setTimer: (fn, ms) => { const h = { fn, ms, cleared: false }; timers.push(h); return h; },
    clearTimer: (h) => { h.cleared = true; },
    notify: (m) => sent.push(m), ...extra,
  });
  return { watch, sent, timers, advance: (ms) => { t += ms; } };
}

test("alert fires once after the threshold, recovery fires once", () => {
  const { watch, sent, timers, advance } = makeWatch();
  watch.onFailure({ err: new Error("429"), rateLimited: true, delayMs: MIN });
  advance(MIN); watch.onFailure({ err: new Error("429"), rateLimited: true, delayMs: 2 * MIN });
  assert.equal(sent.length, 0);
  advance(5 * MIN); watch.onFailure({ err: new Error("429"), rateLimited: true, delayMs: 5 * MIN });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /may-a/); assert.match(sent[0], /2208/); assert.match(sent[0], /429 Cloudflare chặn tạm/);
  assert.match(sent[0], /3 lần/);
  advance(MIN); watch.onFailure({ err: new Error("429"), rateLimited: true, delayMs: 5 * MIN });
  assert.equal(sent.length, 1, "no repeat");
  watch.onReady();
  assert.equal(sent.length, 2); assert.match(sent[1], /đã hồi/);
  watch.onReady();
  assert.equal(sent.length, 2, "ready while healthy is silent");
  assert.equal(timers[0].cleared, true);
});

test("timer fires the alert even when the next retry is far away", () => {
  const { watch, sent, timers, advance } = makeWatch();
  watch.onFailure({ err: new Error("429"), rateLimited: true, delayMs: 15 * MIN });
  assert.equal(timers[0].ms, 5 * MIN);
  advance(5 * MIN); timers[0].fn();
  assert.equal(sent.length, 1);
});

test("short outage recovers silently", () => {
  const { watch, sent, advance } = makeWatch();
  watch.onFailure({ err: new Error("x"), delayMs: 5000 });
  advance(MIN); watch.onReady();
  assert.equal(sent.length, 0);
  assert.equal(watch.state.down, false);
});

test("reason text masks long tokens and is clipped", () => {
  assert.equal(describeReason("x", true), "429 Cloudflare chặn tạm");
  const r = describeReason(new Error(`bad ${"a".repeat(40)} ${"z ".repeat(100)}`), false);
  assert.ok(!r.includes("a".repeat(32)));
  assert.ok(r.length <= 120);
});

test("down message has host, port, reason, tries, next time", () => {
  const m = buildDownMessage({ host: "h", port: "1", reason: "r", attempts: 4, nextAt: Date.now(), downMin: 6 });
  assert.match(m, /h.*1.*r.*4 lần.*thử kế lúc \d{2}:\d{2}/s);
});

test("alert command: NREMOTE_ALERT_CMD wins, tg-send default, none without it", () => {
  assert.deepEqual(resolveAlertCommand({ NREMOTE_ALERT_CMD: "notify-x --chat 1", PATH: "" }), ["notify-x", "--chat", "1"]);
  assert.equal(resolveAlertCommand({ PATH: "/nonexistent-dir" }), null);
  assert.equal(alertThresholdMs({}), 5 * MIN);
  assert.equal(alertThresholdMs({ NREMOTE_TUNNEL_ALERT_MIN: "2" }), 2 * MIN);
  assert.equal(alertThresholdMs({ NREMOTE_TUNNEL_ALERT_MIN: "abc" }), 5 * MIN);
});
