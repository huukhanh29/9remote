#!/usr/bin/env bash
# Install host/ runtime + build deps into host/node_modules (a real directory), replacing the
# old symlink to the globally installed 9remote package. Re-run whenever host/package.json changes.
#
# Usage: scripts/host-deps.sh
# Safe: installs into a scratch dir first, checks node-pty loads, and only then swaps it in.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
HOST="$ROOT/host"
NM="$HOST/node_modules"

mkdir -p "$HOME/.cache"
TMP=$(mktemp -d "$HOME/.cache/9remote-host-deps.XXXXXX")
trap 'rm -rf "$TMP"' EXIT

# Standalone package (not a workspace member) so npm does not pull in web/desktop/gitbook deps.
node -e '
const [hostPkg, rootPkg, out] = process.argv.slice(1);
const h = require(hostPkg), r = require(rootPkg);
const pkg = {
  name: "9remote-host-deps",
  private: true,
  dependencies: { ...h.dependencies, esbuild: (r.devDependencies || {}).esbuild || "^0.27.2" },
  optionalDependencies: { ...(h.optionalDependencies || {}) },
};
require("fs").writeFileSync(out + "/package.json", JSON.stringify(pkg, null, 2));
' "$HOST/package.json" "$ROOT/package.json" "$TMP"

echo "==> npm install (scratch: $TMP)"
(cd "$TMP" && npm install --no-audit --no-fund --loglevel=error)

echo "==> check native modules"
(cd "$TMP" && node -e '
for (const m of ["node-pty", "esbuild"]) { require(m); console.log("  ok", m); }
for (const m of ["node-datachannel", "sharp", "koffi"]) {
  try { require(m); console.log("  ok", m); } catch (e) { console.log("  skip", m, "(" + e.code + ")"); }
}')

if [ -L "$NM" ]; then
  echo "==> remove symlink $NM -> $(readlink "$NM")"
  rm "$NM"
elif [ -d "$NM" ]; then
  mv "$NM" "$NM.old.$$"
fi
mv "$TMP/node_modules" "$NM"
rm -rf "$NM.old.$$"
echo "==> done: $NM ($(ls "$NM" | wc -l | tr -d ' ') packages)"
