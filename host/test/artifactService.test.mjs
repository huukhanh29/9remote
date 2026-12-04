// artifact roots: files under an allowed root open without a terminal; escapes stay blocked.
// Run: node --test host/test/artifactService.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "9r-art-")));
const ROOT = path.join(TMP, "xem");
const OUTSIDE = path.join(TMP, "outside");
fs.mkdirSync(path.join(ROOT, "anh"), { recursive: true });
fs.mkdirSync(OUTSIDE);
fs.writeFileSync(path.join(ROOT, "bo.xem.json"), "{}");
fs.writeFileSync(path.join(OUTSIDE, "secret.txt"), "x");
fs.symlinkSync(path.join(OUTSIDE, "secret.txt"), path.join(ROOT, "anh", "link.txt"));
process.env.NINEREMOTE_ARTIFACT_ROOTS = ROOT;

const { openArtifact } = await import("../features/artifact/artifactService.js");
const { listArtifactRoots } = await import("../features/artifact/artifactRoots.js");

// Passing the jail ends at "Server not ready" because no socket server runs in the test.
const PASSED_JAIL = "Server not ready";

test("file under an allowed root passes the jail", () => {
  assert.equal(openArtifact({ path: path.join(ROOT, "bo.xem.json") }).error, PASSED_JAIL);
});

test("file outside every root keeps the old error", () => {
  assert.equal(openArtifact({ path: path.join(OUTSIDE, "secret.txt") }).error,
    "File is outside every open terminal's workspace");
});

test("symlink inside the root pointing out is blocked", () => {
  assert.equal(openArtifact({ path: path.join(ROOT, "anh", "link.txt") }).error,
    "File is outside every open terminal's workspace");
});

test("dot-dot escaping the root is blocked", () => {
  assert.equal(openArtifact({ path: path.join(ROOT, "..", "outside", "secret.txt") }).error,
    "File is outside every open terminal's workspace");
});

test("sibling folder sharing the root prefix is blocked", () => {
  fs.mkdirSync(`${ROOT}-evil`);
  fs.writeFileSync(path.join(`${ROOT}-evil`, "a.txt"), "x");
  assert.equal(openArtifact({ path: path.join(`${ROOT}-evil`, "a.txt") }).error,
    "File is outside every open terminal's workspace");
});

test("sensitive path inside an allowed root is still denied", { skip: !fs.existsSync("/etc/ssh/ssh_config") }, () => {
  const prev = process.env.NINEREMOTE_ARTIFACT_ROOTS;
  process.env.NINEREMOTE_ARTIFACT_ROOTS = "/etc";
  try {
    assert.equal(openArtifact({ path: "/etc/ssh/ssh_config" }).error, "Access denied");
  } finally { process.env.NINEREMOTE_ARTIFACT_ROOTS = prev; }
});

test("listArtifactRoots: env beats settings beats default, ~ expands, relative and missing dropped", () => {
  const home = TMP;
  fs.mkdirSync(path.join(home, "VNPT", "xem"), { recursive: true });
  const def = listArtifactRoots({ env: {}, settings: {}, home });
  assert.deepEqual(def, [path.join(home, "VNPT", "xem")]);
  const fromSettings = listArtifactRoots({ env: {}, settings: { artifactRoots: ["~/xem", "rel/dir", "/nope-9r"] }, home });
  assert.deepEqual(fromSettings, [ROOT]);
  const fromEnv = listArtifactRoots({ env: { NINEREMOTE_ARTIFACT_ROOTS: `${OUTSIDE}${path.delimiter}~/xem` }, settings: { artifactRoots: ["/x"] }, home });
  assert.deepEqual(fromEnv, [OUTSIDE, ROOT]);
});
