#!/usr/bin/env bash
# Weekly check: does decolua/9remote (GitHub upstream) or npm have something our fork lacks?
# Sends one Telegram line (tg-send -m) only when there is news; silent otherwise.
# Install the Linux timer: scripts/upstream-watch.sh --install   (systemd --user, Monday 09:00)
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

if [ "${1:-}" = "--install" ]; then
  U="$HOME/.config/systemd/user"
  mkdir -p "$U"
  cat > "$U/9remote-upstream-watch.service" <<EOF
[Unit]
Description=9remote: check upstream/npm for news

[Service]
Type=oneshot
ExecStart=/usr/bin/env bash $ROOT/scripts/upstream-watch.sh
EOF
  cat > "$U/9remote-upstream-watch.timer" <<'EOF'
[Unit]
Description=9remote upstream watch (weekly)

[Timer]
OnCalendar=Mon *-*-* 09:00:00
Persistent=true

[Install]
WantedBy=timers.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable --now 9remote-upstream-watch.timer
  systemctl --user list-timers 9remote-upstream-watch.timer --no-pager | head -3
  exit 0
fi

git remote get-url upstream >/dev/null 2>&1 || git remote add upstream https://github.com/decolua/9remote.git
git fetch -q upstream
n=$(git rev-list --count main..upstream/main)
ours=$(node -p 'require("./package.json").version' 2>/dev/null || echo "?")
npm_latest=$(npm view 9remote version 2>/dev/null || echo "?")

msg=""
if [ "$n" -gt 0 ]; then
  msg="9remote: upstream có $n commit mới chưa gộp. Chạy: cd $ROOT && scripts/sync-upstream.sh --remote mac"
fi
if [ "$npm_latest" != "?" ] && [ "$npm_latest" != "$ours" ]; then
  msg="${msg:+$msg. }npm 9remote $npm_latest (fork $ours; chỉ gộp được khi mã nguồn lên GitHub)"
fi

if [ -z "$msg" ]; then
  echo "no news (upstream 0 commit, npm $npm_latest = fork $ours)"
  exit 0
fi
echo "$msg"
# Report the same npm version only once.
state="$HOME/.cache/9remote-upstream-watch.last"
if [ -f "$state" ] && [ "$(cat "$state")" = "$n|$npm_latest" ]; then
  echo "(already reported)"
  exit 0
fi
command -v tg-send >/dev/null 2>&1 && tg-send -m "$msg" >/dev/null 2>&1 || true
mkdir -p "$(dirname "$state")"
echo "$n|$npm_latest" > "$state"
