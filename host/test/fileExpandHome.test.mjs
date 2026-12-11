import test from "node:test";
import assert from "node:assert/strict";
import { expandHomePath } from "../features/fileExplorer/handlers/FileHandler.js";

test("expandHomePath expands ~ and ~/ against host home directory", () => {
  assert.equal(expandHomePath("~", "/home/khanh"), "/home/khanh");
  assert.equal(expandHomePath("~/VNPT/kb/a.md", "/home/khanh"), "/home/khanh/VNPT/kb/a.md");
  assert.equal(expandHomePath("~/VNPT/kb/a.md", "/Users/khanhdh"), "/Users/khanhdh/VNPT/kb/a.md");
  assert.equal(expandHomePath("/etc/hosts", "/home/khanh"), "/etc/hosts");
  assert.equal(expandHomePath("~other/file", "/home/khanh"), "~other/file");
});
