import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findClaudeConfigDir, buildAutoResumeLine, uuidFromPresenceLinks, findAgyConversationId, autoResumeEnabled } from "../features/terminal/autoResume.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "9r-autoresume-"));
const ID = "11111111-2222-3333-4444-555555555555";
function transcript(home, profile, id = ID) {
  const d = path.join(home, profile, "projects", "-home-x-proj");
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, `${id}.jsonl`), "{}\n");
}

test("claude config dir: finds the profile that holds the transcript", () => {
  const home = tmp();
  transcript(home, ".claude2");
  assert.equal(findClaudeConfigDir(ID, home), path.join(home, ".claude2"));
  assert.equal(findClaudeConfigDir("nope", home), null);
});

test("claude config dir: ~/.claude wins when both have it", () => {
  const home = tmp();
  transcript(home, ".claude2"); transcript(home, ".claude");
  assert.equal(findClaudeConfigDir(ID, home), path.join(home, ".claude"));
});

test("resume line: claude in ~/.claude has no prefix, yolo appended", () => {
  const home = tmp(); transcript(home, ".claude");
  assert.equal(buildAutoResumeLine("claude", ID, { home }), `claude --resume ${ID} --dangerously-skip-permissions`);
});

test("resume line: claude in another profile gets CLAUDE_CONFIG_DIR", () => {
  const home = tmp(); transcript(home, ".claude2");
  assert.equal(buildAutoResumeLine("claude", ID, { home, platform: "linux" }),
    `CLAUDE_CONFIG_DIR=${path.join(home, ".claude2")} claude --resume ${ID} --dangerously-skip-permissions`);
  assert.equal(buildAutoResumeLine("claude", ID, { home, platform: "win32" }), `claude --resume ${ID} --dangerously-skip-permissions`);
});

test("resume line: no transcript, no line; ui agents map to engine; unknown agent null", () => {
  assert.equal(buildAutoResumeLine("claude", ID, { home: tmp() }), null);
  assert.equal(buildAutoResumeLine("aider", ID), null);
  assert.equal(buildAutoResumeLine("claude", ""), null);
});

test("resume line: agy uses its catalog command with yolo", () => {
  assert.equal(buildAutoResumeLine("antigravity", ID), `agy --conversation ${ID} --dangerously-skip-permissions`);
});

test("NREMOTE_AUTO_RESUME=0 disables", () => {
  assert.equal(autoResumeEnabled({ NREMOTE_AUTO_RESUME: "0" }), false);
  assert.equal(autoResumeEnabled({}), true);
});

const LOCK = `/home/u/.gemini/antigravity-cli/presence/${ID}.lock`;
test("presence links: picks the uuid of the lock file", () => {
  assert.equal(uuidFromPresenceLinks(["/dev/null", "socket:[1]", LOCK]), ID);
  assert.equal(uuidFromPresenceLinks(["/dev/null", "/tmp/other.lock"]), null);
});

function fakeProc(root, pid, { comm, ppid, env = "", fds = [] }) {
  const d = path.join(root, String(pid));
  fs.mkdirSync(path.join(d, "fd"), { recursive: true });
  fs.writeFileSync(path.join(d, "stat"), `${pid} (${comm}) S ${ppid} 1 1 0`);
  fs.writeFileSync(path.join(d, "environ"), env);
  fds.forEach((target, i) => fs.symlinkSync(target, path.join(d, "fd", String(i + 3))));
}

test("agy lookup: finds lock held by the agy of that tab (child process too)", () => {
  const root = tmp();
  fakeProc(root, 100, { comm: "bash", ppid: 1, env: "NINE_REMOTE_SESSION_ID=tabA\0" });
  fakeProc(root, 200, { comm: "agy", ppid: 100, env: "A=1\0NINE_REMOTE_SESSION_ID=tabA\0", fds: ["/dev/null"] });
  fakeProc(root, 201, { comm: "agy-worker", ppid: 200, fds: [LOCK] });
  fakeProc(root, 300, { comm: "agy", ppid: 1, env: "NINE_REMOTE_SESSION_ID=tabB\0", fds: [`/x/antigravity-cli/presence/${"9".repeat(8)}-9999-9999-9999-999999999999.lock`] });
  assert.equal(findAgyConversationId("tabA", { procRoot: root, platform: "linux" }), ID);
  assert.equal(findAgyConversationId("tabB", { procRoot: root, platform: "linux" }), "99999999-9999-9999-9999-999999999999");
  assert.equal(findAgyConversationId("tabC", { procRoot: root, platform: "linux" }), null);
});

test("agy lookup: not Linux or no proc dir → null", () => {
  assert.equal(findAgyConversationId("tabA", { platform: "darwin" }), null);
  assert.equal(findAgyConversationId("tabA", { procRoot: "/nonexistent-proc", platform: "linux" }), null);
});
