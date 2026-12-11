import test from "node:test";
import assert from "node:assert/strict";
import { resolveKeyPressAction, splitTypeTextSegments } from "../features/remote/handlers/KeyboardHandler.js";
import { resolveRemotePoint } from "../features/remote/handlers/MouseHandler.js";

test("resolveKeyPressAction maps shifted symbols to base key + shift on Linux and macOS", () => {
  assert.deepEqual(resolveKeyPressAction("@", [], "linux"), {
    type: "keyTap",
    key: "2",
    modifiers: ["shift"],
    releaseModifiers: false
  });
  assert.deepEqual(resolveKeyPressAction("@", ["shift"], "darwin"), {
    type: "keyTap",
    key: "2",
    modifiers: ["shift"],
    releaseModifiers: false
  });
  assert.deepEqual(resolveKeyPressAction("_", [], "linux"), {
    type: "keyTap",
    key: "-",
    modifiers: ["shift"],
    releaseModifiers: false
  });
  assert.deepEqual(resolveKeyPressAction("A", [], "linux"), {
    type: "keyTap",
    key: "a",
    modifiers: ["shift"],
    releaseModifiers: false
  });
  assert.deepEqual(resolveKeyPressAction("@", ["control"], "linux"), {
    type: "keyTap",
    key: "2",
    modifiers: ["control", "shift"],
    releaseModifiers: true
  });
});

test("resolveKeyPressAction normalizes aliases, ignores IME sentinels, and handles Linux Unicode", () => {
  assert.equal(resolveKeyPressAction("Dead", [], "linux"), null);
  assert.equal(resolveKeyPressAction("Process", [], "darwin"), null);
  assert.equal(resolveKeyPressAction("Unidentified", [], "linux"), null);
  assert.deepEqual(resolveKeyPressAction("arrowup", [], "linux"), {
    type: "keyTap",
    key: "up",
    modifiers: [],
    releaseModifiers: false
  });
  assert.deepEqual(resolveKeyPressAction("Return", ["shift"], "darwin"), {
    type: "keyTap",
    key: "enter",
    modifiers: ["shift"],
    releaseModifiers: false
  });
  assert.deepEqual(resolveKeyPressAction("đ", [], "linux"), {
    type: "unicodePaste",
    text: "đ"
  });
  assert.deepEqual(resolveKeyPressAction("@", [], "win32"), {
    type: "typeString",
    text: "@"
  });
});

test("splitTypeTextSegments splits shifted symbols, newlines, and Linux Unicode", () => {
  assert.deepEqual(splitTypeTextSegments("a@b", "linux"), [
    { type: "typeString", text: "a" },
    { type: "keyTap", key: "2", modifiers: ["shift"] },
    { type: "typeString", text: "b" }
  ]);
  assert.deepEqual(splitTypeTextSegments("Xin chào @khanh", "linux"), [
    { type: "unicodePaste", text: "Xin chào @khanh" }
  ]);
  assert.deepEqual(splitTypeTextSegments("a\nb\tc", "darwin"), [
    { type: "typeString", text: "a" },
    { type: "keyTap", key: "enter", modifiers: [] },
    { type: "typeString", text: "b" },
    { type: "keyTap", key: "tab", modifiers: [] },
    { type: "typeString", text: "c" }
  ]);
});

test("resolveRemotePoint maps Linux dual-monitor primary at x>0 accurately", () => {
  const hdmiPrimary = { x: 1920, y: 0, w: 1920, h: 1080, primary: true };
  const edpSecondary = { x: 0, y: 0, w: 1920, h: 1080, primary: false };

  assert.deepEqual(
    resolveRemotePoint({ percentX: 50, percentY: 50, active: hdmiPrimary, screenSize: { width: 3840, height: 1080 }, platform: "linux" }),
    { x: 2880, y: 540 }
  );
  assert.deepEqual(
    resolveRemotePoint({ percentX: 0, percentY: 0, active: hdmiPrimary, screenSize: { width: 3840, height: 1080 }, platform: "linux" }),
    { x: 1920, y: 0 }
  );
  assert.deepEqual(
    resolveRemotePoint({ percentX: 50, percentY: 50, active: edpSecondary, screenSize: { width: 3840, height: 1080 }, platform: "linux" }),
    { x: 960, y: 540 }
  );
  // macOS primary keeps logical screenSize mapping
  assert.deepEqual(
    resolveRemotePoint({ percentX: 50, percentY: 50, active: { x: 0, y: 0, w: 1920, h: 1080, primary: true }, screenSize: { width: 1440, height: 900 }, platform: "darwin" }),
    { x: 720, y: 450 }
  );
});
