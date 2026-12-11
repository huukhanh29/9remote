// A failed self-probe must not cost a new quick tunnel (trycloudflare rate limit).
// Run: node host/test/tunnelKeepAlive.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { edgeVerdict } from "../cli/utils/cloudflared.js";

test("live connections always keep the tunnel", () => {
  assert.equal(edgeVerdict(1, 100), "keep");
});

test("zero connections restarts after 3 failed probes", () => {
  assert.equal(edgeVerdict(0, 2), "wait");
  assert.equal(edgeVerdict(0, 3), "restart");
});

test("unknown connection state waits 20 probes", () => {
  assert.equal(edgeVerdict(null, 3), "wait");
  assert.equal(edgeVerdict(null, 19), "wait");
  assert.equal(edgeVerdict(null, 20), "restart");
});
