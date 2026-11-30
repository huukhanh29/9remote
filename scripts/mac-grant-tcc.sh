#!/usr/bin/env bash
# macOS: does the node binary that runs 9remote 2200 (LaunchAgent cc.9remote.local2200) have
# Accessibility + Screen Recording? SIP blocks writing TCC.db, so the grant itself is a click in
# System Settings. --open prepares it: opens both panes, copies the node path to the clipboard
# and reveals it in Finder. Paste the path with "/" in the file chooser (do not type it: the
# Vietnamese input method mangles "versions").
#   scripts/mac-grant-tcc.sh          # check (needs sudo to read the system TCC.db)
#   scripts/mac-grant-tcc.sh --open   # check, then open the panes for the missing grants
set -euo pipefail
[ "$(uname -s)" = Darwin ] || { echo "macOS only"; exit 0; }

PLIST="$HOME/Library/LaunchAgents/cc.9remote.local2200.plist"
NODE=$(/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:0' "$PLIST" 2>/dev/null || true)
[ -x "$NODE" ] || { echo "cannot find node from $PLIST"; exit 1; }
echo "node: $NODE"

DB="/Library/Application Support/com.apple.TCC/TCC.db"
SQL="select service||'='||auth_value from access where client='$NODE' and service in ('kTCCServiceAccessibility','kTCCServiceScreenCapture')"
if [ "$(id -u)" = 0 ]; then rows=$(sqlite3 "$DB" "$SQL" 2>&1) || rows="ERR"
else rows=$(sudo sqlite3 "$DB" "$SQL" 2>&1) || rows="ERR"; fi
if [ "$rows" = ERR ] || printf %s "$rows" | grep -qiE 'unable|denied|password|Error'; then
  echo "cannot read TCC.db (need sudo in a terminal, or run: sudo HOME=\$HOME $0)"; exit 3
fi
acc=$(printf '%s\n' "$rows" | sed -n 's/^kTCCServiceAccessibility=//p' | head -1)
scr=$(printf '%s\n' "$rows" | sed -n 's/^kTCCServiceScreenCapture=//p' | head -1)
state() { [ "$1" = 2 ] && echo "OK" || echo "MISSING"; }
echo "Accessibility:    $(state "${acc:-}")"
echo "Screen Recording: $(state "${scr:-}")"

if [ "${acc:-}" = 2 ] && [ "${scr:-}" = 2 ]; then exit 0; fi
[ "${1:-}" = "--open" ] || { echo "run with --open to prepare the grant"; exit 2; }

printf %s "$NODE" | pbcopy
open -R "$NODE"
[ "${acc:-}" = 2 ] || open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
sleep 1
[ "${scr:-}" = 2 ] || open "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
cat <<EOF
Path copied to clipboard. In each pane: turn on the existing "node" entry, or press + ,
press / in the file chooser, Cmd+V, Enter, Open. Then:
  launchctl kickstart -k gui/\$(id -u)/cc.9remote.local2200
and re-run this script to confirm.
EOF
