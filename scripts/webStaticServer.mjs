#!/usr/bin/env node
// Pure static HTTP server for host/dist/web so Tailscale Funnel can expose the
// custom 9Remote web UI safely without exposing any host localhost-only APIs.
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = resolve(fileURLToPath(new URL(".", import.meta.url)));
const DEFAULT_ROOT = resolve(__dirname, "..", "host", "dist", "web");
const WEB_ROOT = resolve(process.env.NREMOTE_WEB_ROOT || DEFAULT_ROOT);
const HOST = process.env.NREMOTE_WEB_HOST || "127.0.0.1";
const PORT = parseInt(process.env.NREMOTE_WEB_PORT || "2210", 10);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json"
};

function sendFile(res, filePath) {
  const resolved = resolve(filePath);
  if (resolved !== WEB_ROOT && !resolved.startsWith(`${WEB_ROOT}${sep}`)) return false;
  if (!existsSync(resolved)) return false;
  let st;
  try {
    st = statSync(resolved);
  } catch {
    return false;
  }
  if (!st.isFile()) return false;

  const ext = extname(resolved).toLowerCase();
  const isImmutable = resolved.includes(`${sep}_next${sep}static${sep}`);
  res.writeHead(200, {
    "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
    "Cache-Control": isImmutable ? "public, max-age=31536000, immutable" : "no-cache",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(readFileSync(resolved));
  return true;
}

const server = createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { "Content-Type": "text/plain" });
    res.end("Method Not Allowed");
    return;
  }

  let pathname = "/";
  try {
    pathname = decodeURIComponent(new URL(req.url || "/", "http://localhost").pathname);
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain" });
    res.end("Bad Request");
    return;
  }

  if (pathname === "/health") {
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ ok: true, webRootExists: existsSync(WEB_ROOT) }));
    return;
  }

  if (pathname === "/" || pathname === "/ui") {
    res.writeHead(302, { Location: "/workspace" });
    res.end();
    return;
  }

  const cleanPath = pathname.replace(/^\/+/, "");
  if (cleanPath.split(/[\\/]/).includes("..")) {
    res.writeHead(400, { "Content-Type": "text/plain" });
    res.end("Bad Request");
    return;
  }

  const direct = join(WEB_ROOT, cleanPath);
  if (sendFile(res, direct)) return;
  if (sendFile(res, `${direct}.html`)) return;
  if (sendFile(res, join(direct, "index.html"))) return;

  const isRsc = req.headers.rsc === "1" || cleanPath.endsWith(".txt");
  if (isRsc) {
    if (cleanPath.startsWith("workspace/terminal/") && sendFile(res, join(WEB_ROOT, "workspace", "terminal", "default.txt"))) return;
    if (sendFile(res, join(WEB_ROOT, "workspace.txt"))) return;
  }

  if (pathname.startsWith("/workspace")) {
    if (sendFile(res, join(WEB_ROOT, "workspace.html"))) return;
    if (sendFile(res, join(WEB_ROOT, "workspace", "index.html"))) return;
  }
  if (pathname.startsWith("/login")) {
    if (sendFile(res, join(WEB_ROOT, "login.html"))) return;
    if (sendFile(res, join(WEB_ROOT, "login", "index.html"))) return;
  }

  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not Found");
});

server.listen(PORT, HOST, () => {
  console.log(`[9remote-web-static] serving ${WEB_ROOT} on http://${HOST}:${PORT}`);
});
