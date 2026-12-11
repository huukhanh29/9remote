// Keyboard Handler for Remote Desktop
import { execFile, spawnSync } from "child_process";
import { REMOTE_CONFIG } from "../REMOTE_CONFIG.js";

// US QWERTY shifted symbols -> unshifted base key for robotjs keyTap(..., ["shift"]).
// Needed because robotjs typeString on X11 drops MOD_SHIFT for non-alpha symbols
// (so "@" types "2"), and on macOS CGEventKeyboardSetUnicodeString with keyCode=0
// can conflict with IMEs like GoNhanh or terminals.
export const US_SHIFTED_CHAR_MAP = {
  "!": "1",
  "@": "2",
  "#": "3",
  "$": "4",
  "%": "5",
  "^": "6",
  "&": "7",
  "*": "8",
  "(": "9",
  ")": "0",
  "_": "-",
  "+": "=",
  "{": "[",
  "}": "]",
  "|": "\\",
  ":": ";",
  "\"": "'",
  "<": ",",
  ">": ".",
  "?": "/",
  "~": "`"
};

const KEY_ALIASES = {
  return: "enter",
  arrowup: "up",
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
  esc: "escape",
  del: "delete",
  " ": "space"
};

const IGNORED_KEYS = new Set(["unidentified", "dead", "process", ""]);

export function resolveKeyPressAction(key, modifier = [], platform = process.platform) {
  if (!key || typeof key !== "string") return null;
  const lower = key.toLowerCase();
  if (IGNORED_KEYS.has(lower)) return null;

  const mods = Array.isArray(modifier) ? [...modifier] : [];

  if (key.length === 1) {
    if (key === " " && mods.length > 0) {
      return { type: "keyTap", key: "space", modifiers: mods, releaseModifiers: true };
    }
    const hard = mods.filter((m) => m !== "shift");
    if (hard.length > 0) {
      const shiftedBase = US_SHIFTED_CHAR_MAP[key];
      const tapKey = shiftedBase || key.toLowerCase();
      const nextMods = shiftedBase && !mods.includes("shift") ? [...mods, "shift"] : mods;
      return { type: "keyTap", key: tapKey, modifiers: nextMods, releaseModifiers: true };
    }
    if (platform === "linux" || platform === "darwin") {
      if (US_SHIFTED_CHAR_MAP[key]) {
        return { type: "keyTap", key: US_SHIFTED_CHAR_MAP[key], modifiers: ["shift"], releaseModifiers: false };
      }
      if (key >= "A" && key <= "Z") {
        return { type: "keyTap", key: key.toLowerCase(), modifiers: ["shift"], releaseModifiers: false };
      }
      if (platform === "linux" && key.charCodeAt(0) > 127) {
        return { type: "unicodePaste", text: key };
      }
    }
    return { type: "typeString", text: key };
  }

  const normalized = KEY_ALIASES[lower] ?? lower;
  return { type: "keyTap", key: normalized, modifiers: mods, releaseModifiers: false };
}

export function splitTypeTextSegments(text, platform = process.platform) {
  if (!text || typeof text !== "string") return [];
  if (platform === "win32") return [{ type: "typeString", text }];
  if (platform === "linux" && /[^\x00-\x7F]/.test(text)) {
    return [{ type: "unicodePaste", text }];
  }

  const segments = [];
  let buf = "";
  const flush = () => {
    if (buf) {
      segments.push({ type: "typeString", text: buf });
      buf = "";
    }
  };

  for (const ch of text) {
    if (ch === "\n") {
      flush();
      segments.push({ type: "keyTap", key: "enter", modifiers: [] });
    } else if (ch === "\t") {
      flush();
      segments.push({ type: "keyTap", key: "tab", modifiers: [] });
    } else if (US_SHIFTED_CHAR_MAP[ch]) {
      flush();
      segments.push({ type: "keyTap", key: US_SHIFTED_CHAR_MAP[ch], modifiers: ["shift"] });
    } else if (platform === "linux" && ch >= "A" && ch <= "Z") {
      flush();
      segments.push({ type: "keyTap", key: ch.toLowerCase(), modifiers: ["shift"] });
    } else {
      buf += ch;
    }
  }
  flush();
  return segments;
}

function pasteTextViaLinuxClipboard(robot, text) {
  const res = spawnSync("xclip", ["-selection", "clipboard"], {
    input: text,
    encoding: "utf8",
    timeout: 1500
  });
  if (res.status !== 0) {
    // Fallback if xclip is unavailable
    robot.typeString(text);
    return;
  }
  robot.keyTap("v", ["control"]);
}

function executeKeyAction(robot, action) {
  if (!action) return;
  if (action.type === "keyTap") {
    robot.keyTap(action.key, action.modifiers || []);
    if (action.releaseModifiers && action.modifiers?.length) {
      for (const m of action.modifiers) robot.keyToggle(m, "up");
    }
  } else if (action.type === "unicodePaste") {
    pasteTextViaLinuxClipboard(robot, action.text);
  } else if (action.type === "typeString") {
    robot.typeString(action.text);
  }
}

// macOS Spaces switch — AppleScript bypasses macOS synthetic-event filter that blocks robotjs.
function macSpaceSwitch(combo) {
  let script;
  if (combo.type === "missionControl") {
    // Open Mission Control — user adds Space manually (no reliable AppleScript)
    script = `tell application "System Events" to key code 160`;
  } else {
    script = `tell application "System Events" to key code ${combo.keyCode} using ${combo.mods}`;
  }
  execFile("osascript", ["-e", script], (err) => { if (err) console.error("osascript error:", err.message); });
}

export class KeyboardHandler {
  constructor(robot, resourceManager) {
    this.robot = robot;
    this.resourceManager = resourceManager;
    this.lastKey = null;
    this.lastKeyPress = 0;
    this._typeQueue = [];
    this._typing = false;
  }

  _drainTypeQueue() {
    if (this._typing) return;
    const next = this._typeQueue.shift();
    if (!next) return;
    this._typing = true;
    const { socketId, text } = next;
    setTimeout(() => {
      try {
        const segments = splitTypeTextSegments(text, process.platform);
        for (const seg of segments) executeKeyAction(this.robot, seg);
        this.resourceManager.updateClientActivity(socketId);

        // Reset idle counter and clear cache for immediate screen update
        const clientData = this.resourceManager.getClient(socketId);
        if (clientData) {
          clientData.idleFrameCount = 0;
          if (clientData.tileManager) {
            clientData.tileManager.clearScreenCache();
          }
        }
      } catch (typeError) {
        console.error("Robot typeString error:", typeError.message);
      } finally {
        this._typing = false;
        if (this._typeQueue.length > 0) this._drainTypeQueue();
      }
    }, 10);
  }

  setupKeyboardHandlers(socket, requireAuth) {
    const robot = this.robot;

    socket.on("key-press", requireAuth((data) => {
      const now = Date.now();
      // Drop only true duplicates (same key re-emitted within 10ms by a client
      // race), not legit double-letter typing (c→o→m→m lands 25-100ms apart).
      const isDup = data.key === this.lastKey && now - this.lastKeyPress < 10;
      this.lastKey = data.key;
      this.lastKeyPress = now;
      if (isDup) return;

      try {
        if (!data.key || typeof data.key !== "string") return;
        const action = resolveKeyPressAction(data.key, data.modifier || [], process.platform);
        if (!action) return;

        executeKeyAction(robot, action);

        // Reset idle counter to speed up streaming after keypress
        const clientData = this.resourceManager.getClient(socket.id);
        if (clientData) {
          clientData.idleFrameCount = 0;
        }
        this.resourceManager.updateClientActivity(socket.id);
      } catch (error) {
        console.error("Key press error:", error.message);
      }
    }));

    socket.on("desktop-switch", requireAuth((data) => {
      try {
        const direction = data?.direction;
        const combo = REMOTE_CONFIG.desktopSwitch[process.platform]?.[direction];
        if (!combo) return;
        if (process.platform === "darwin") macSpaceSwitch(combo);
        else robot.keyTap(combo[0], combo[1]);
        const clientData = this.resourceManager.getClient(socket.id);
        if (clientData) clientData.idleFrameCount = 0;
        this.resourceManager.updateClientActivity(socket.id);
      } catch (error) {
        console.error("Desktop switch error:", error.message);
      }
    }));

    socket.on("type-text", requireAuth((data) => {
      try {
        if (!data.text || typeof data.text !== "string") return;

        let text = data.text;
        if (text.length > REMOTE_CONFIG.throttling.maxTextLength) {
          text = text.substring(0, REMOTE_CONFIG.throttling.maxTextLength);
        }

        const safeText = text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");
        if (!safeText) return;

        // Queue instead of dropping fast mobile typing batches
        if (this._typeQueue.length < 32) {
          this._typeQueue.push({ socketId: socket.id, text: safeText });
          this._drainTypeQueue();
        }
      } catch (error) {
        console.error("Type text error:", error.message);
      }
    }));
  }
}
