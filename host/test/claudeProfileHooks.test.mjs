import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { claudeProfileSettingsPaths } from "../features/terminal/hookManager.js";

test("claudeProfileSettingsPaths lists ~/.claude<suffix>/settings.json only", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "nr-claude-profiles-"));
  const mk = (dir, withSettings = true) => {
    fs.mkdirSync(path.join(home, dir), { recursive: true });
    if (withSettings) fs.writeFileSync(path.join(home, dir, "settings.json"), "{}");
  };
  mk(".claude");            // the default profile is handled by PATHS.claude, not listed here
  mk(".claude2");
  mk(".claude-te");
  mk(".claude-empty", false);
  fs.writeFileSync(path.join(home, ".claude.json"), "{}");
  mk("claude3");
  try {
    assert.deepEqual(claudeProfileSettingsPaths(home), [
      path.join(home, ".claude-te", "settings.json"),
      path.join(home, ".claude2", "settings.json"),
    ]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
