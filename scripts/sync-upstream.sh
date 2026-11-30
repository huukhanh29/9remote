#!/usr/bin/env bash
# Pull decolua/9remote (upstream) into our fork's main without losing our commits, then build,
# restart the local 2200 service and (optionally) sync another machine. Never force-pushes,
# never touches the global npm 9remote (port 2208).
#
# Usage:
#   scripts/sync-upstream.sh                 # merge upstream/main -> test on branch -> push main
#   scripts/sync-upstream.sh --continue      # after fixing a merge conflict (git add + git commit)
#   scripts/sync-upstream.sh --check         # only list what upstream has that we don't
#   scripts/sync-upstream.sh --pull          # sync THIS machine with origin/main (other machine)
# Options:
#   --remote HOST[:DIR]   after pushing, run --pull on HOST over ssh (DIR default: ~/9remote)
#   --yes                 do not ask before pushing
#   --no-restart          build only, do not restart the 2200 service
#   --no-test             skip host tests
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
PORT=${NREMOTE_PORT:-2200}
MODE=merge YES=0 RESTART=1 TEST=1 REMOTE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --continue) MODE=continue ;;
    --check) MODE=check ;;
    --pull) MODE=pull ;;
    --remote) REMOTE=${2:?--remote needs HOST[:DIR]}; shift ;;
    --yes|-y) YES=1 ;;
    --no-restart) RESTART=0 ;;
    --no-test) TEST=0 ;;
    -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 64 ;;
  esac
  shift
done

say() { printf '\n==> %s\n' "$*"; }
die() { printf '\nLOI: %s\n' "$*" >&2; exit 1; }

# ssh sessions on macOS have no nvm in PATH.
if ! command -v node >/dev/null 2>&1 && [ -d "$HOME/.nvm/versions/node" ]; then
  NODE_DIR=$(ls -d "$HOME"/.nvm/versions/node/*/bin | tail -1)
  export PATH="$NODE_DIR:$PATH"
fi
command -v node >/dev/null || die "node not found"

need_clean() { [ -z "$(git status --porcelain --untracked-files=no)" ] || die "working tree has uncommitted changes; commit or stash first"; }

ensure_deps() { # $1 = base commit to diff host/package.json against (optional)
  if [ -L host/node_modules ] || [ ! -d host/node_modules ]; then
    say "host/node_modules is not a local install -> scripts/host-deps.sh"
    bash scripts/host-deps.sh
  elif [ -n "${1:-}" ] && ! git diff --quiet "$1" HEAD -- host/package.json; then
    say "host/package.json changed -> scripts/host-deps.sh"
    bash scripts/host-deps.sh
  fi
}

build() {
  say "build host/dist (scripts/syncHostFast.mjs)"
  node scripts/syncHostFast.mjs
}

# host/index.js patches the prebuilt web bundle by exact string; after upstream changes the web
# bundle those strings may stop matching and the patch silently stops applying. Report them.
check_patches() {
  say "check host/index.js web-bundle patches"
  node -e '
const fs = require("fs"), path = require("path");
const src = fs.readFileSync("host/index.js", "utf8");
const lits = [...src.matchAll(/text\.includes\("((?:[^"\\]|\\.)*)"\)/g)].map((m) => JSON.parse("\"" + m[1] + "\""));
const dirs = ["host/dist/web", "host/web", "web/out"].filter((d) => fs.existsSync(d));
if (!dirs.length) { console.log("  (no web bundle found, skipped)"); process.exit(0); }
const files = [];
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
  const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(js|html)$/.test(e.name)) files.push(p); } };
walk(dirs[0]);
const text = files.map((f) => fs.readFileSync(f, "utf8")).join("\n");
let miss = 0;
for (const l of lits) { const ok = text.includes(l); if (!ok) miss++; console.log((ok ? "  ok   " : "  MISS ") + l.slice(0, 90)); }
console.log(miss ? `  ${miss}/${lits.length} patch(es) no longer match ${dirs[0]}: review host/index.js` : `  all ${lits.length} patches match`);
'
}

run_tests() {
  [ "$TEST" = 1 ] || { say "tests skipped (--no-test)"; return 0; }
  # Gate = fast host tests that pass on our main (scripts/sync-upstream.tests). The full host suite
  # takes >10 min, has ~21 pre-existing failures and some tests hang (browser, mDNS), so it is not used.
  say "host tests (scripts/sync-upstream.tests)"
  local TESTLOG="$HOME/.cache/9remote-sync-test.log" files
  mkdir -p "$HOME/.cache"
  files=$(grep -vE '^[[:space:]]*(#|$)' scripts/sync-upstream.tests | while read -r f; do [ -f "$f" ] && echo "$f"; done)
  # shellcheck disable=SC2086
  node --test --test-timeout=30000 $files > "$TESTLOG" 2>&1 || {
    grep -E '^✖|^not ok|^ℹ (pass|fail)' "$TESTLOG" | sort -u | tail -20
    die "host tests failed (log: $TESTLOG)"
  }
  grep -E '^ℹ (tests|pass|fail)' "$TESTLOG" | tr '\n' ' '; echo
  rm -f "$TESTLOG"
}

restart_service() {
  [ "$RESTART" = 1 ] || { say "restart skipped (--no-restart)"; return 0; }
  say "restart 9remote $PORT (only this service, 2208 untouched)"
  case "$(uname -s)" in
    Linux) systemctl --user restart "9remote-$PORT.service" ;;
    Darwin) launchctl kickstart -k "gui/$(id -u)/cc.9remote.local$PORT" ;;
    *) echo "  unsupported OS, restart $PORT yourself"; return 0 ;;
  esac
  local i code
  for i in $(seq 1 30); do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "http://127.0.0.1:$PORT/" || true)
    case "$code" in 2??|3??) echo "  http://127.0.0.1:$PORT -> $code"; return 0 ;; esac
    sleep 1
  done
  die "9remote $PORT did not answer after restart (last code: ${code:-none})"
}

sync_remote() {
  [ -n "$REMOTE" ] || return 0
  local host=${REMOTE%%:*} dir="~/9remote"
  [ "$REMOTE" != "$host" ] && dir=${REMOTE#*:}
  say "sync $host:$dir"
  local flags="--pull --yes"
  [ "$RESTART" = 1 ] || flags="$flags --no-restart"
  [ "$TEST" = 1 ] || flags="$flags --no-test"
  ssh "$host" "cd $dir && bash scripts/sync-upstream.sh $flags"
}

finish_branch() { # on sync/upstream-* with merge committed
  local br base
  br=$(git branch --show-current)
  base=$(git merge-base main HEAD)
  ensure_deps "$base"
  build
  check_patches
  run_tests
  restart_service
  if [ "$YES" != 1 ]; then
    printf '\nTry 9remote %s now. Push to origin/main? [y/N] ' "$PORT"
    read -r ans
    case "$ans" in y|Y|yes) ;; *)
      echo "Not pushed. Still on $br. Roll back: git switch main && node scripts/syncHostFast.mjs && restart $PORT"
      exit 0 ;;
    esac
  fi
  git switch -q main
  git merge -q --ff-only "$br"
  git push origin main
  git branch -q -d "$br"
  say "main = $(git log --oneline -1)"
  sync_remote
}

git remote get-url upstream >/dev/null 2>&1 || die "missing remote 'upstream' (git remote add upstream https://github.com/decolua/9remote.git)"
git config rerere.enabled true

case "$MODE" in
  check)
    git fetch -q upstream
    n=$(git rev-list --count main..upstream/main)
    echo "upstream/main has $n commit(s) not in main"
    git log --oneline main..upstream/main | head -50
    ;;

  pull)
    need_clean
    [ "$(git branch --show-current)" = main ] || die "switch to main first"
    before=$(git rev-parse HEAD)
    git fetch -q origin
    git merge -q --ff-only origin/main || die "main has diverged from origin/main; resolve by hand"
    say "main = $(git log --oneline -1)"
    ensure_deps "$before"
    build
    restart_service
    ;;

  continue)
    br=$(git branch --show-current)
    case "$br" in sync/upstream-*) ;; *) die "not on a sync/upstream-* branch" ;; esac
    [ ! -f "$(git rev-parse --git-dir)/MERGE_HEAD" ] || die "merge still in progress: fix files, git add, git commit"
    need_clean
    finish_branch
    ;;

  merge)
    [ "$(git branch --show-current)" = main ] || die "switch to main first"
    need_clean
    git fetch -q origin
    git fetch -q upstream
    if [ "$(git rev-list --count main..origin/main)" -gt 0 ]; then
      git merge -q --ff-only origin/main || die "main has diverged from origin/main; resolve by hand"
    fi
    n=$(git rev-list --count main..upstream/main)
    if [ "$n" = 0 ]; then
      echo "upstream has nothing new (main already contains upstream/main)."
      echo "npm latest: $(npm view 9remote version 2>/dev/null || echo '?') (npm may be ahead of GitHub; only GitHub source can be merged)"
      exit 0
    fi
    say "upstream has $n new commit(s)"
    git log --oneline main..upstream/main | head -30
    stamp=$(date +%Y%m%d-%H%M)
    git tag "backup/pre-upstream-$stamp" main
    echo "  backup tag: backup/pre-upstream-$stamp"
    git switch -q -c "sync/upstream-$stamp"
    if ! git merge --no-edit upstream/main; then
      echo
      echo "CONFLICT. Files:"
      git diff --name-only --diff-filter=U | sed 's/^/  /'
      echo "Keep our behaviour, then: git add <files> && git commit --no-edit && scripts/sync-upstream.sh --continue"
      echo "Abort: git merge --abort && git switch main && git branch -D sync/upstream-$stamp"
      exit 2
    fi
    finish_branch
    ;;
esac
