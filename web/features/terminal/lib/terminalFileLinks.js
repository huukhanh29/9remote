// Ctrl+Click (Linux/Win) or Cmd/Ctrl+Click (Mac) file-path & URL links in xterm.js.
// Opens local files (especially .md and ~/VNPT/kb files) directly in 9remote's side preview/editor panel.

const PREVIEW_EXTENSIONS = new Set([
  ".md", ".markdown", ".mdx",
  ".html", ".htm",
  ".svg", ".mmd", ".mermaid",
  ".pdf",
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".ico", ".avif"
]);

// Known file extensions for bare/relative filenames without a leading slash or ~
const KNOWN_FILE_EXT_RE = /\.(?:md|markdown|mdx|txt|log|json|jsonl|ya?ml|toml|ini|conf|cfg|env|xml|csv|tsv|sql|sh|bash|zsh|fish|ps1|bat|cmd|js|mjs|cjs|jsx|ts|tsx|py|java|kt|go|rs|rb|php|c|cc|cpp|h|hpp|cs|swift|dart|vue|svelte|css|scss|less|html|htm|svg|mmd|mermaid|pdf|png|jpe?g|webp|gif|docx?|xlsx?|pptx?|lock|gradle|properties|dockerfile|makefile)$/i;

// Characters that can wrap a path in terminal output (markdown, prose, quotes, ANSI tables)
const TRAILING_PUNCT_RE = /[.,;!?]+$/;

// Match candidates:
// 1. http(s)://... URLs
// 2. file:///... URIs
// 3. ~/... home-relative paths
// 4. /... absolute POSIX paths (at least 2 chars after /)
// 5. ./ or ../ relative paths
// 6. path/with/slash.ext or barefile.ext (restricted to known file extensions to avoid false positives)
const CANDIDATE_RE = /(?:https?:\/\/[^\s"'`<>()[\]{}]+|file:\/\/\/[^\s"'`<>()[\]{}]+|~\/[^\s"'`<>()[\]{}]+|(?<![A-Za-z0-9_:/.-])\/[A-Za-z0-9._@%+-][^\s"'`<>()[\]{}]*|(?<![A-Za-z0-9_:/.-])\.\.?\/[^\s"'`<>()[\]{}]+|(?<![A-Za-z0-9_:/.-])(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.[A-Za-z0-9]{1,10}(?:(?::\d+(?::\d+)?)|(?:#L\d+(?:-L?\d+)?))?)/g;

const URL_RE = /^https?:\/\//i;
const DATE_OR_RATIO_RE = /^\d{1,4}\/\d{1,4}(?:\/\d{1,4})?$/;
const VERSION_OR_IP_RE = /^(?:v?\d+(?:\.\d+)+)$/i;

export function isPreviewPreferred(filePath) {
  if (!filePath) return false;
  const lower = filePath.toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot < 0) return false;
  return PREVIEW_EXTENSIONS.has(lower.slice(dot));
}

function stripBalancedTrailing(token) {
  let s = token;
  while (s.length > 0) {
    const last = s[s.length - 1];
    if (last === ")" && !s.includes("(")) {
      s = s.slice(0, -1);
      continue;
    }
    if (last === "]" && !s.includes("[")) {
      s = s.slice(0, -1);
      continue;
    }
    if (last === "}" && !s.includes("{")) {
      s = s.slice(0, -1);
      continue;
    }
    if (TRAILING_PUNCT_RE.test(s)) {
      s = s.replace(TRAILING_PUNCT_RE, "");
      continue;
    }
    // Trailing single colon not followed by line number (e.g. "path/to/file.md:")
    if (last === ":") {
      s = s.slice(0, -1);
      continue;
    }
    break;
  }
  return s;
}

/**
 * Parse a raw matched token into { kind, rawPath, line, column }.
 * Supports suffixes: `:123`, `:123:45`, `#L123`, `#L123-L150`.
 */
export function parseLinkToken(rawToken) {
  const text = stripBalancedTrailing(rawToken);
  if (!text) return null;

  if (URL_RE.test(text)) {
    return { kind: "url", text, url: text };
  }

  let body = text;
  let line = null;
  let column = null;

  // #L123 or #L123-L145
  const hashMatch = /#L(\d+)(?:-L?\d+)?$/i.exec(body);
  if (hashMatch) {
    line = Number(hashMatch[1]);
    body = body.slice(0, hashMatch.index);
  } else {
    // :123 or :123:45
    const colonMatch = /:(\d+)(?::(\d+))?$/.exec(body);
    if (colonMatch) {
      line = Number(colonMatch[1]);
      if (colonMatch[2]) column = Number(colonMatch[2]);
      body = body.slice(0, colonMatch.index);
    }
  }

  if (!body || DATE_OR_RATIO_RE.test(body) || VERSION_OR_IP_RE.test(body)) {
    return null;
  }

  // Absolute, file://, ~/, ./, ../ paths
  const isExplicitPath =
    body.startsWith("file:///") ||
    body.startsWith("~/") ||
    body.startsWith("./") ||
    body.startsWith("../") ||
    body.startsWith("/");

  if (isExplicitPath) {
    // Avoid matching bare "/something" that is likely a slash command (e.g. "/compact", "/help")
    // unless it has a second path segment ("/home/..." or "/etc/hosts") or a known file extension.
    if (body.startsWith("/") && !body.startsWith("file:///")) {
      const rest = body.slice(1);
      const hasSecondSegment = rest.includes("/") && !rest.endsWith("/");
      if (!hasSecondSegment && !KNOWN_FILE_EXT_RE.test(body)) return null;
      // Reject API-like paths with no file extension and very short single-letter segments? Keep multi-segment POSIX paths with dot or real dirs
      if (!KNOWN_FILE_EXT_RE.test(body) && !/^\/(?:Users|home|tmp|var|etc|opt|mnt|Volumes|private)\//.test(body)) {
        return null;
      }
    }
    return { kind: "file", text, rawPath: body, line, column };
  }

  // Relative paths or bare filenames: require a known file extension
  if (!KNOWN_FILE_EXT_RE.test(body)) return null;

  return { kind: "file", text, rawPath: body, line, column };
}

function normalizePosixPath(p) {
  const isAbs = p.startsWith("/");
  const parts = p.split("/");
  const out = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
      else if (!isAbs) out.push("..");
    } else {
      out.push(part);
    }
  }
  return (isAbs ? "/" : "") + out.join("/");
}

/**
 * Resolve rawPath against homeDir and cwd into an absolute POSIX path when possible.
 */
export function resolveFilePath(rawPath, { homeDir = "", cwd = "" } = {}) {
  if (!rawPath) return "";
  let p = rawPath;

  if (p.startsWith("file:///")) {
    p = p.slice("file://".length);
    try { p = decodeURIComponent(p); } catch {}
    return normalizePosixPath(p);
  }

  if (p === "~" || p.startsWith("~/")) {
    const home = String(homeDir || "").replace(/\/+$/, "");
    if (!home) return p;
    return normalizePosixPath(home + p.slice(1));
  }

  if (p.startsWith("/")) {
    return normalizePosixPath(p);
  }

  const base = String(cwd || "").replace(/\/+$/, "");
  if (!base) return p;
  return normalizePosixPath(`${base}/${p}`);
}

/**
 * Find all clickable file & URL links inside a single logical line string.
 * Returns array of { kind, startIndex, endIndex, text, path?, url?, line?, column?, preview? }.
 */
export function findLinksInText(lineText, { homeDir = "", cwd = "" } = {}) {
  if (!lineText) return [];
  const results = [];
  CANDIDATE_RE.lastIndex = 0;
  let m;
  while ((m = CANDIDATE_RE.exec(lineText)) !== null) {
    const raw = m[0];
    const parsed = parseLinkToken(raw);
    if (!parsed) continue;
    const startIndex = m.index;
    const endIndex = startIndex + parsed.text.length;
    if (parsed.kind === "url") {
      results.push({
        kind: "url",
        startIndex,
        endIndex,
        text: parsed.text,
        url: parsed.url
      });
    } else {
      const resolved = resolveFilePath(parsed.rawPath, { homeDir, cwd });
      if (!resolved) continue;
      results.push({
        kind: "file",
        startIndex,
        endIndex,
        text: parsed.text,
        path: resolved,
        line: parsed.line,
        column: parsed.column,
        preview: isPreviewPreferred(resolved)
      });
    }
  }
  return results;
}

/**
 * Map a character offset inside a wrapped logical line back to 1-based xterm { x, y }.
 */
function offsetToBufferPos(offset, lineStarts, startLineNumber) {
  let rowIdx = 0;
  for (let i = lineStarts.length - 1; i >= 0; i--) {
    if (offset >= lineStarts[i]) {
      rowIdx = i;
      break;
    }
  }
  return {
    x: offset - lineStarts[rowIdx] + 1,
    y: startLineNumber + rowIdx
  };
}

/**
 * Register a custom link provider on an xterm.js Terminal instance.
 * Links activate only on Ctrl+Click (Linux/Win) or Cmd/Ctrl+Click (Mac).
 */
export function registerTerminalFileLinks(term, { getHomeDir, getCwd, onOpenFile } = {}) {
  if (!term || typeof term.registerLinkProvider !== "function") {
    return { dispose() {} };
  }

  return term.registerLinkProvider({
    provideLinks(bufferLineNumber, callback) {
      const buffer = term.buffer?.active;
      if (!buffer) return callback(undefined);

      // bufferLineNumber is 1-based; buffer.getLine is 0-based.
      let startRow = bufferLineNumber - 1;
      while (startRow > 0 && buffer.getLine(startRow)?.isWrapped) {
        startRow--;
      }

      let endRow = startRow;
      while (endRow + 1 < buffer.length && buffer.getLine(endRow + 1)?.isWrapped) {
        endRow++;
      }

      let fullText = "";
      const lineStarts = [];
      for (let r = startRow; r <= endRow; r++) {
        lineStarts.push(fullText.length);
        const line = buffer.getLine(r);
        if (!line) continue;
        // Trim trailing whitespace only on the final physical line of the wrapped group.
        fullText += line.translateToString(r === endRow);
      }

      if (!fullText.trim()) return callback(undefined);

      const homeDir = typeof getHomeDir === "function" ? getHomeDir() : "";
      const cwd = typeof getCwd === "function" ? getCwd() : "";
      const matches = findLinksInText(fullText, { homeDir, cwd });
      if (!matches.length) return callback(undefined);

      const startLineNumber = startRow + 1;
      const links = matches.map((item) => ({
        range: {
          start: offsetToBufferPos(item.startIndex, lineStarts, startLineNumber),
          end: offsetToBufferPos(Math.max(item.startIndex, item.endIndex - 1), lineStarts, startLineNumber)
        },
        text: item.text,
        decorations: {
          pointerCursor: true,
          underline: true
        },
        activate(event) {
          if (!event?.ctrlKey && !event?.metaKey) return;
          if (item.kind === "url") {
            try { window.open(item.url, "_blank", "noopener,noreferrer"); } catch {}
            return;
          }
          if (typeof onOpenFile === "function") {
            const opts = { preview: item.preview };
            if (item.line) opts.line = item.line;
            if (item.column) opts.column = item.column;
            onOpenFile(item.path, opts);
          }
        }
      }));

      callback(links);
    }
  });
}
