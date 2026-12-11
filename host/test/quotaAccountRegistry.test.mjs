import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  computeClaudeKeychainService,
  listClaudeProfiles,
  parseClaudeCliUsageOutput
} from "../features/quotaTracker/fetchers/claudeFetcher.js";
import {
  decodeAgyAccountBlob,
  listAntigravityAccounts,
  parseAgyUsageOutput
} from "../features/quotaTracker/fetchers/antigravityFetcher.js";
import { summarizeRouterDaily } from "../features/quotaTracker/fetchers/claude9Fetcher.js";
import { setupQuotaTrackerHandlers } from "../features/quotaTracker/quotaTrackerSocket.js";
import { shouldUseClipboardPasteKey } from "../features/terminal/handlers/InputHandler.js";
import {
  buildAgyFallbackCommand,
  buildAgyResumeCommand,
  computeRemainingPct,
  isAgyQuotaExhaustedText,
  pickBestAgyCandidate
} from "../features/quotaTracker/agySwapper.js";

test("computeClaudeKeychainService matches default and hashed custom config dir", () => {
  assert.equal(
    computeClaudeKeychainService("/Users/khanhdh/.claude", "/Users/khanhdh"),
    "Claude Code-credentials"
  );
  assert.equal(
    computeClaudeKeychainService("/Users/khanhdh/.claude2", "/Users/khanhdh"),
    "Claude Code-credentials-58448107"
  );
});

test("parseClaudeCliUsageOutput extracts session and weekly usage", () => {
  const sample = [
    "Current session: 24% used · resets 2026-12-06T12:00:00Z",
    "Current week (all models): 61% used · resets 2026-12-10T00:00:00Z"
  ].join("\n");
  const parsed = parseClaudeCliUsageOutput(sample);
  assert.equal(parsed.session.usedPercent, 24);
  assert.equal(parsed.weekly.usedPercent, 61);
  assert.ok(parsed.session.resetsAt > 0);
  assert.ok(parsed.weekly.resetsAt > 0);
});

test("decodeAgyAccountBlob handles plain JSON and go-keyring-base64", () => {
  const plain = JSON.stringify({
    token: { access_token: "a", refresh_token: "r" },
    auth_method: "consumer",
    id_token_email: "alice@example.com"
  });
  assert.equal(decodeAgyAccountBlob(plain).email, "alice@example.com");

  const b64 = `go-keyring-base64:${Buffer.from(plain, "utf-8").toString("base64")}`;
  const decoded = decodeAgyAccountBlob(b64);
  assert.equal(decoded.email, "alice@example.com");
  assert.equal(decoded.token.refresh_token, "r");
});

test("parseAgyUsageOutput skips disabled rows and separates buckets", () => {
  const out = [
    "Gemini Models\tWeekly Limit Remaining\t95%\t2026-12-13T01:40:16Z",
    "Gemini Models\tFive Hour Limit Remaining\t84%\t2026-12-06T06:40:16Z",
    "Claude and GPT models\tWeekly Limit Remaining\t0%\t2026-12-10T11:48:37Z",
    "Claude and GPT models\tFive Hour Limit Remaining\tdisabled\t"
  ].join("\n");
  const parsed = parseAgyUsageOutput(out, "gemini-4-neon");
  assert.equal(parsed.session.usedPercent, 16);
  assert.equal(parsed.weekly.usedPercent, 5);
  assert.equal(parsed.buckets.length, 1);
  assert.equal(parsed.buckets[0].name, "Claude/GPT wk");
  assert.equal(parsed.buckets[0].usedPercent, 100);
});

test("summarizeRouterDaily aggregates today and 7-day totals with optional provider filter", () => {
  const today = new Date().toISOString().slice(0, 10);
  const rows = [
    {
      dateKey: today,
      data: JSON.stringify({
        requests: 10,
        promptTokens: 1000,
        completionTokens: 500,
        cost: 0.25,
        byProvider: {
          codex: { requests: 4, promptTokens: 400, completionTokens: 200, cost: 0.1 }
        }
      })
    },
    {
      dateKey: "2020-01-01",
      data: JSON.stringify({
        requests: 5,
        promptTokens: 200,
        completionTokens: 100,
        cost: 0.05,
        byProvider: {
          codex: { requests: 2, promptTokens: 100, completionTokens: 50, cost: 0.02 }
        }
      })
    }
  ];
  const all = summarizeRouterDaily(rows);
  assert.equal(all.todayRequests, 10);
  assert.equal(all.todayTokens, 1500);
  assert.equal(all.weekRequests, 15);
  assert.equal(all.weekTokens, 1800);

  const codex = summarizeRouterDaily(rows, "codex");
  assert.equal(codex.todayRequests, 4);
  assert.equal(codex.weekRequests, 6);
});

test("listClaudeProfiles and listAntigravityAccounts discover isolated fake home", async () => {
  const fakeHome = await mkdtemp(join(tmpdir(), "9remote-quota-test-"));
  try {
    await mkdir(join(fakeHome, ".claude"), { recursive: true });
    await mkdir(join(fakeHome, ".claude2"), { recursive: true });
    await writeFile(join(fakeHome, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "one@test.dev" } }));
    await writeFile(join(fakeHome, ".claude2", ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "two@test.dev" } }));

    const claudes = await listClaudeProfiles(fakeHome);
    assert.deepEqual(claudes.map((c) => [c.id, c.email]), [
      ["claude:default", "one@test.dev"],
      ["claude:claude2", "two@test.dev"]
    ]);

    const agyStore = join(fakeHome, ".gemini", "agy-accounts");
    await mkdir(agyStore, { recursive: true });
    await writeFile(join(agyStore, ".intended"), "1700000000 b@test.dev\n");
    await writeFile(join(agyStore, "a@test.dev.keyring"), JSON.stringify({ token: { access_token: "x" }, id_token_email: "a@test.dev" }));
    await writeFile(join(agyStore, "b@test.dev.keyring"), JSON.stringify({ token: { access_token: "y" }, id_token_email: "b@test.dev" }));

    const agys = await listAntigravityAccounts(fakeHome);
    assert.equal(agys.length, 2);
    assert.equal(agys[0].email, "b@test.dev");
    assert.equal(agys[0].active, true);
    assert.equal(agys[1].email, "a@test.dev");
    assert.equal(agys[1].active, false);
  } finally {
    await rm(fakeHome, { recursive: true, force: true });
  }
});

test("quota:accounts:check validates missing target", async () => {
  const handlers = new Map();
  setupQuotaTrackerHandlers({ on: (ev, fn) => handlers.set(ev, fn) });
  const res = await new Promise((resolve) => handlers.get("quota:accounts:check")({}, resolve));
  assert.equal(res.success, false);
});

test("isAgyQuotaExhaustedText matches real API quota errors and ignores normal chat", () => {
  assert.equal(
    isAgyQuotaExhaustedText("\x1b[31mRESOURCE_EXHAUSTED (code 429): Resets in 2h15m\x1b[0m"),
    true
  );
  assert.equal(
    isAgyQuotaExhaustedText("You have exhausted your capacity on this model."),
    true
  );
  assert.equal(
    isAgyQuotaExhaustedText("Bạn hãy kiểm tra quota giúp tôi nhé"),
    false
  );
});

test("pickBestAgyCandidate selects highest remaining non-active account above threshold", () => {
  const accounts = [
    { id: "agy:cur@a.com", group: "agy", accountName: "cur@a.com", active: true },
    { id: "agy:low@a.com", group: "agy", accountName: "low@a.com", active: false },
    { id: "agy:best@a.com", group: "agy", accountName: "best@a.com", active: false }
  ];
  const quotaMap = {
    "agy:cur@a.com": { status: "ok", session: { usedPercent: 95, resetsAt: 2000 }, weekly: { usedPercent: 50, resetsAt: 5000 } },
    "agy:low@a.com": { status: "ok", session: { usedPercent: 96, resetsAt: 1500 }, weekly: { usedPercent: 20, resetsAt: 4000 } },
    "agy:best@a.com": { status: "ok", session: { usedPercent: 15, resetsAt: 3000 }, weekly: { usedPercent: 10, resetsAt: 6000 } }
  };
  assert.equal(computeRemainingPct(quotaMap["agy:best@a.com"]), 85);
  const { chosen, nextResetAt } = pickBestAgyCandidate(accounts, quotaMap, {
    excludeCurrent: true,
    minRemainingPct: 10
  });
  assert.equal(chosen.account.accountName, "best@a.com");
  assert.equal(chosen.remainingPct, 85);
  assert.equal(nextResetAt, 1500);
});

test("buildAgyResumeCommand and buildAgyFallbackCommand safely quote prompts", () => {
  const uuid = "0eadcb8c-63a4-4af9-9894-746e8a7de25a";
  const cmd = buildAgyResumeCommand({ conversationId: uuid, prompt: "Làm 'tiếp' đi" });
  assert.equal(cmd, `agy --dangerously-skip-permissions -r ${uuid} -i 'Làm '\\''tiếp'\\'' đi'`);

  const cmdQuiet = buildAgyResumeCommand({ conversationId: uuid, noPrompt: true });
  assert.equal(cmdQuiet, `agy --dangerously-skip-permissions -r ${uuid}`);

  const fb = buildAgyFallbackCommand({ conversationId: uuid, prompt: "Tiếp", home: "/home/u" });
  assert.ok(fb.includes("/home/u/.gemini/antigravity-cli/brain/0eadcb8c-63a4-4af9-9894-746e8a7de25a/.system_generated/logs/transcript.jsonl"));
  assert.ok(fb.startsWith("agy --dangerously-skip-permissions -i "));
});

test("quota:agy:swap validates required sessionId", async () => {
  const handlers = new Map();
  setupQuotaTrackerHandlers({ on: (ev, fn) => handlers.set(ev, fn) });
  const res = await new Promise((resolve) => handlers.get("quota:agy:swap")({}, resolve));
  assert.equal(res.success, false);
});

test("shouldUseClipboardPasteKey falls back to file path for agy, ssh, and headless linux", () => {
  assert.equal(shouldUseClipboardPasteKey({ isImage: false, activeAgent: "claude" }), false);
  assert.equal(shouldUseClipboardPasteKey({ isImage: true, activeAgent: "antigravity" }), false);
  assert.equal(shouldUseClipboardPasteKey({ isImage: true, activeAgent: "claude", hasAgyChild: true }), false);
  assert.equal(shouldUseClipboardPasteKey({ isImage: true, activeAgent: null, foregroundProcess: "ssh" }), false);
  assert.equal(shouldUseClipboardPasteKey({ isImage: true, activeAgent: "claude", platform: "linux", env: {} }), false);
  assert.equal(
    shouldUseClipboardPasteKey({ isImage: true, activeAgent: "claude", platform: "linux", env: { DISPLAY: ":0" } }),
    true
  );
  assert.equal(
    shouldUseClipboardPasteKey({ isImage: true, activeAgent: "claude", platform: "darwin", env: {} }),
    true
  );
});
