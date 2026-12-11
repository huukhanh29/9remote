import test from "node:test";
import assert from "node:assert/strict";
import {
  findLinksInText,
  resolveFilePath,
  isPreviewPreferred,
  registerTerminalFileLinks
} from "../features/terminal/lib/terminalFileLinks.js";

test("detects ~/VNPT/kb markdown paths and expands homeDir on Linux and Mac", () => {
  const linux = findLinksInText("Xem chi tiết ở ~/VNPT/kb/tasks/abc/spec.md.", {
    homeDir: "/home/khanh",
    cwd: "/home/khanh/VNPT/SUAN/suan"
  });
  assert.equal(linux.length, 1);
  assert.equal(linux[0].kind, "file");
  assert.equal(linux[0].path, "/home/khanh/VNPT/kb/tasks/abc/spec.md");
  assert.equal(linux[0].preview, true);

  const mac = findLinksInText("(`~/VNPT/kb/nhat-ky/log/mac/2026-12.md:42`)", {
    homeDir: "/Users/khanhdh",
    cwd: "/Users/khanhdh/VNPT/SUAN/suan"
  });
  assert.equal(mac.length, 1);
  assert.equal(mac[0].path, "/Users/khanhdh/VNPT/kb/nhat-ky/log/mac/2026-12.md");
  assert.equal(mac[0].line, 42);
  assert.equal(mac[0].preview, true);
});

test("detects file:/// URIs with #L line numbers and decodes URI spaces", () => {
  const links = findLinksInText("Link: file:///home/khanh/VNPT/kb/my%20note.md#L15-L30", {
    homeDir: "/home/khanh"
  });
  assert.equal(links.length, 1);
  assert.equal(links[0].path, "/home/khanh/VNPT/kb/my note.md");
  assert.equal(links[0].line, 15);
  assert.equal(links[0].preview, true);
});

test("detects absolute and relative paths with :line:col and avoids false positives", () => {
  const links = findLinksInText(
    "Check /home/khanh/VNPT/9remote/host/index.js:120:5 and ./docs/guide.md, ignore v2.1.0, 100.65.102.42, /compact, 04/12",
    { homeDir: "/home/khanh", cwd: "/home/khanh/VNPT/SUAN/suan" }
  );
  assert.equal(links.length, 2);
  assert.equal(links[0].path, "/home/khanh/VNPT/9remote/host/index.js");
  assert.equal(links[0].line, 120);
  assert.equal(links[0].column, 5);
  assert.equal(links[0].preview, false);

  assert.equal(links[1].path, "/home/khanh/VNPT/SUAN/suan/docs/guide.md");
  assert.equal(links[1].preview, true);
});

test("detects http/https URLs without confusing them with file paths", () => {
  const links = findLinksInText("Open https://cntt.vnpt.vn/browse/CSDLTSKN-1920 and ~/VNPT/kb/a.md", {
    homeDir: "/home/khanh"
  });
  assert.equal(links.length, 2);
  assert.equal(links[0].kind, "url");
  assert.equal(links[0].url, "https://cntt.vnpt.vn/browse/CSDLTSKN-1920");
  assert.equal(links[1].kind, "file");
  assert.equal(links[1].path, "/home/khanh/VNPT/kb/a.md");
});

test("registerTerminalFileLinks joins wrapped lines and activates only on Ctrl/Cmd+Click", () => {
  let provider = null;
  const mockLines = [
    { isWrapped: false, translateToString: () => "See ~/VNPT/kb/tasks/very-long-" },
    { isWrapped: true, translateToString: () => "slug/spec.md:18 for details" }
  ];
  const mockTerm = {
    buffer: {
      active: {
        length: mockLines.length,
        getLine: (i) => mockLines[i]
      }
    },
    registerLinkProvider(p) {
      provider = p;
      return { dispose() {} };
    }
  };

  const opened = [];
  registerTerminalFileLinks(mockTerm, {
    getHomeDir: () => "/home/khanh",
    getCwd: () => "/home/khanh/VNPT/SUAN/suan",
    onOpenFile: (p, opts) => opened.push({ p, opts })
  });

  let provided = null;
  provider.provideLinks(2, (links) => { provided = links; });
  assert.equal(provided.length, 1);
  assert.deepEqual(provided[0].range.start, { x: 5, y: 1 });
  assert.deepEqual(provided[0].range.end, { x: 15, y: 2 });

  // Plain click must NOT open
  provided[0].activate({ ctrlKey: false, metaKey: false });
  assert.equal(opened.length, 0);

  // Ctrl+Click opens in preview mode at line 18
  provided[0].activate({ ctrlKey: true, metaKey: false });
  assert.equal(opened.length, 1);
  assert.equal(opened[0].p, "/home/khanh/VNPT/kb/tasks/very-long-slug/spec.md");
  assert.deepEqual(opened[0].opts, { preview: true, line: 18 });

  // Cmd+Click (macOS) also opens
  provided[0].activate({ ctrlKey: false, metaKey: true });
  assert.equal(opened.length, 2);
});

test("resolveFilePath normalizes .. segments and isPreviewPreferred checks markdown/images", () => {
  assert.equal(resolveFilePath("../kb/README.md", { cwd: "/Users/khanhdh/VNPT/SUAN" }), "/Users/khanhdh/VNPT/kb/README.md");
  assert.equal(isPreviewPreferred("/tmp/a.md"), true);
  assert.equal(isPreviewPreferred("/tmp/a.ts"), false);
});
