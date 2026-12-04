// Pure helpers for the "bo xem" manifest (bo.xem.json): validate it and resolve its files.
import { XEM_VERSION, XEM_MAX_COLUMNS } from "../constants/fileExplorer.js";

const str = (v) => (typeof v === "string" ? v : "");
const list = (v) => (Array.isArray(v) ? v : []);
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

const normColumn = (c) => ({ nhan: str(c?.nhan), loai: str(c?.loai), tep: str(c?.tep), ghiChu: str(c?.ghiChu) });
const normChange = (c, i) => ({ so: Number.isFinite(c?.so) ? c.so : i + 1, moTa: str(c?.moTa), nguon: str(c?.nguon) });
const normScreen = (m, i) => ({
  id: str(m?.id) || `man-${i}`,
  ten: str(m?.ten),
  ghiChu: str(m?.ghiChu),
  cot: list(m?.cot).slice(0, XEM_MAX_COLUMNS).map(normColumn),
  thayDoi: list(m?.thayDoi).map(normChange)
});

// Returns { ok: true, manifest } or { ok: false, error } — the error is shown to the user.
export function parseXemManifest(text) {
  let raw;
  try { raw = JSON.parse(text); } catch (e) { return { ok: false, error: `invalid JSON (${e.message})` }; }
  if (!isObj(raw)) return { ok: false, error: "manifest must be an object" };
  if (raw.version !== XEM_VERSION) return { ok: false, error: `unsupported version ${raw.version}` };
  if (!Array.isArray(raw.man)) return { ok: false, error: "missing man[]" };
  return {
    ok: true,
    manifest: {
      tieuDe: str(raw.tieuDe), cheDo: str(raw.cheDo), taoLuc: str(raw.taoLuc), ghiChu: str(raw.ghiChu),
      man: raw.man.map(normScreen)
    }
  };
}

// Absolute path of a bundle file (manifest dir + tep), or null when tep is empty,
// absolute, or climbs out with "..". The host's own path guard is still the real jail.
export function resolveBundleFile(manifestPath, tep) {
  if (!manifestPath || typeof tep !== "string" || !tep || tep.includes("\0")) return null;
  if (/^([/\\]|[a-zA-Z]:)/.test(tep)) return null;
  const segments = tep.split(/[/\\]/).filter((s) => s && s !== ".");
  if (!segments.length || segments.includes("..")) return null;
  const cut = Math.max(manifestPath.lastIndexOf("/"), manifestPath.lastIndexOf("\\"));
  if (cut < 0) return null;
  return `${manifestPath.slice(0, cut + 1)}${segments.join(manifestPath[cut])}`;
}
