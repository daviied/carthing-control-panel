#!/usr/bin/env bash
# CI only: runs the bundled script on a clean Ubuntu, then checks the result.
set -euo pipefail
export HOME=$(mktemp -d); export XDG_CONFIG_HOME=$HOME/.config; unset XDG_DATA_HOME || true
D=$XDG_CONFIG_HOME/deskthing; mkdir -p "$D"
echo '{"weather":{"name":"weather","enabled":true}}' > "$D/apps.json"
bash dist/install-ubuntu.sh </dev/null
bash dist/install-ubuntu.sh </dev/null >/dev/null   # a second run must also work
python3 - "$D" <<'PY'
import json, os, sys
d = sys.argv[1]; a = json.load(open(d + '/apps.json'))
assert a['weather']['enabled'] and a['controlpanel']['enabled'] and a['controlpanel']['manifest']['id'] == 'controlpanel'
assert os.path.exists(d + '/apps/controlpanel/server/index.js')
PY
for c in pactl playerctl xdotool gio xdg-open gnome-screenshot; do command -v $c >/dev/null || { echo "missing $c"; exit 1; }; done
test -x "$HOME/.local/bin/control-panel-editor"
echo "ok   install script"
if [ -e /dev/uinput ]; then
  sudo chmod 666 /dev/uinput   # CI has no user at the screen, so "uaccess" gives nothing
  node scripts/test-keys.mjs
fi
