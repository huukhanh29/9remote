import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { resolveListenPath } from "../features/terminal/socketPath.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sockpath-"));

test("plain or missing path is used as is", () => {
  const p = path.join(tmp(), "pty-daemon.sock");
  assert.equal(resolveListenPath(p), p);
  fs.writeFileSync(p, "");
  assert.equal(resolveListenPath(p), p);
});

test("dangling symlink resolves to its target", () => {
  const dir = tmp();
  const target = path.join(dir, "shared", "pty-daemon.sock");
  const link = path.join(dir, "pty-daemon.sock");
  fs.symlinkSync(target, link);
  assert.equal(resolveListenPath(link), target);
});

test("relative symlink resolves against the link's folder", () => {
  const dir = tmp();
  const link = path.join(dir, "a", "pty-daemon.sock");
  fs.mkdirSync(path.dirname(link));
  fs.symlinkSync("../b/real.sock", link);
  assert.equal(resolveListenPath(link), path.join(dir, "b", "real.sock"));
});
