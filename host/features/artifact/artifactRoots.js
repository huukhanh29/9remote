// Extra folders an artifact may live in besides terminal workspaces (env > settings > default).
import fs from "fs";
import os from "os";
import path from "path";
import { readSettings } from "../../lib/settings.js";
import { ARTIFACT_ROOTS } from "./constants.js";

const CASE_INSENSITIVE_FS = process.platform === "darwin" || process.platform === "win32";
const fold = (p) => (CASE_INSENSITIVE_FS ? p.toLowerCase() : p);

export const isUnder = (child, parent) => {
  const c = fold(child), p = fold(parent);
  return c === p || c.startsWith(p + path.sep);
};

const expandHome = (p, home) => (p === "~" || p.startsWith("~/") ? path.join(home, p.slice(1)) : p);

// Realpath'd roots that exist; relative entries are dropped so a root never depends on cwd.
export function listArtifactRoots({ env = process.env, settings = readSettings(), home = os.homedir() } = {}) {
  const fromEnv = env[ARTIFACT_ROOTS.ENV]?.split(path.delimiter);
  const raw = fromEnv || settings[ARTIFACT_ROOTS.SETTINGS_KEY] || ARTIFACT_ROOTS.DEFAULTS;
  const roots = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (typeof entry !== "string") continue;
    const abs = expandHome(entry.trim(), home);
    if (!path.isAbsolute(abs)) continue;
    try { roots.push(fs.realpathSync(abs)); } catch { /* missing root: nothing to allow */ }
  }
  return roots;
}

// filePath must already be realpath'd, so a symlink pointing out of a root is not "under" it.
export const isInArtifactRoot = (filePath, roots) => roots.some((root) => isUnder(filePath, root));
