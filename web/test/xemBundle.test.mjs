// Pure helpers behind the "bo xem" viewer. Run: node --test web/test/xemBundle.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { parseXemManifest, resolveBundleFile } from "../features/fileExplorer/lib/xemBundle.js";
import { getTextPreviewKind, startsRendered } from "../features/fileExplorer/constants/fileExplorer.js";

const MANIFEST = "/Users/x/VNPT/xem/slug/bo.xem.json";
const good = {
  version: 1, tieuDe: "T", cheDo: "plan", taoLuc: "2026-12-04T00:00:00Z", ghiChu: "n",
  man: [{
    id: "a", ten: "Man A", ghiChu: "g",
    cot: [{ nhan: "Hien tai", loai: "anh", tep: "anh/a.png" }, { nhan: "Du kien", loai: "html", tep: "html/a.html", ghiChu: "c" }],
    thayDoi: [{ so: 1, moTa: "d", nguon: "F-1" }]
  }]
};

test("parses a valid manifest and keeps the contract field names", () => {
  const r = parseXemManifest(JSON.stringify(good));
  assert.equal(r.ok, true);
  assert.equal(r.manifest.man[0].cot[1].tep, "html/a.html");
  assert.equal(r.manifest.man[0].thayDoi[0].nguon, "F-1");
});

test("rejects bad JSON, wrong shape, wrong version, missing man", () => {
  for (const text of ["{nope", "[]", "null", JSON.stringify({ ...good, version: 2 }), JSON.stringify({ version: 1 })]) {
    const r = parseXemManifest(text);
    assert.equal(r.ok, false, text);
    assert.ok(r.error);
  }
});

test("keeps at most 3 columns and fills defaults for missing fields", () => {
  const cot = [1, 2, 3, 4].map((n) => ({ nhan: `c${n}`, loai: "anh", tep: `anh/${n}.png` }));
  const r = parseXemManifest(JSON.stringify({ version: 1, man: [{ cot }, {}] }));
  assert.equal(r.manifest.man[0].cot.length, 3);
  assert.equal(r.manifest.man[1].id, "man-1");
  assert.deepEqual(r.manifest.man[1].cot, []);
});

test("resolveBundleFile joins under the manifest dir", () => {
  assert.equal(resolveBundleFile(MANIFEST, "anh/a.png"), "/Users/x/VNPT/xem/slug/anh/a.png");
  assert.equal(resolveBundleFile(MANIFEST, "./anh//a.png"), "/Users/x/VNPT/xem/slug/anh/a.png");
});

test("resolveBundleFile blocks .., absolute and empty paths", () => {
  for (const tep of ["../x.png", "anh/../../x.png", "/etc/passwd", "\\win", "C:\\x.png", "", "..", "a\0b", null, 5]) {
    assert.equal(resolveBundleFile(MANIFEST, tep), null, String(tep));
  }
  assert.equal(resolveBundleFile("bo.xem.json", "a.png"), null);
});

test("resolveBundleFile keeps the host's backslash separator", () => {
  assert.equal(resolveBundleFile("C:\\xem\\bo.xem.json", "anh/a.png"), "C:\\xem\\anh\\a.png");
});

test(".xem.json is a text preview kind that opens rendered; other json does not", () => {
  assert.equal(getTextPreviewKind("/a/bo.xem.json"), "xem");
  assert.equal(getTextPreviewKind("/a/BO.XEM.JSON"), "xem");
  assert.equal(getTextPreviewKind("/a/data.json"), null);
  assert.equal(startsRendered("xem", false), true);
  assert.equal(startsRendered("markdown", false), false);
  assert.equal(startsRendered("markdown", true), true);
  assert.equal(startsRendered(null, true), false);
});
