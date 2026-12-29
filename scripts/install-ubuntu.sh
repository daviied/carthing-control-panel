#!/usr/bin/env bash
# Installs all that the Car Thing Control Panel needs on Ubuntu, and the app itself.
# Run: bash install-ubuntu.sh     It is safe to run it again.
set -euo pipefail

ID=controlpanel
SELF=$(readlink -f "$0")
WARN=()
say()  { printf '\n\033[1;33m%s\033[0m\n' "$*"; }
ok()   { printf '  \033[32mOK\033[0m  %s\n' "$*"; }
warn() { printf '  \033[31m!!\033[0m  %s\n' "$*"; WARN+=("$*"); }

[ "$(id -u)" -ne 0 ] || { echo "Do not use sudo. The script asks for your password when necessary."; exit 1; }
command -v apt-get >/dev/null || { echo "This script needs Ubuntu or a system with apt."; exit 1; }

say "1/5  Tools"
sudo apt-get update -qq || warn "The package list did not update"
# package : function
while IFS=: read -r pkg use; do
  if dpkg-query -W -f='${Status}' "$pkg" 2>/dev/null | grep -q 'ok installed'; then ok "$use ($pkg)"
  elif sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$pkg" >/dev/null 2>&1 </dev/null; then ok "$use ($pkg)"
  else warn "$use: cannot install $pkg"; fi
done <<'PKGS'
pulseaudio-utils:Volume, app mixer, audio output
playerctl:Media buttons
python3:Keyboard shortcuts and text
xdotool:Keyboard shortcuts on X11
gnome-screenshot:Screenshots
scrot:Screenshots on X11
libglib2.0-bin:Launch programs
xdg-utils:Open websites, files, and folders
libnotify-bin:Desktop messages
curl:Editor shortcut
PKGS

say "2/5  Permission to send keys"
# "uaccess" gives access only to the user who sits at the computer.
sudo mkdir -p /etc/modules-load.d /etc/udev/rules.d
echo uinput | sudo tee /etc/modules-load.d/control-panel.conf >/dev/null
echo 'KERNEL=="uinput", SUBSYSTEM=="misc", TAG+="uaccess", OPTIONS+="static_node=uinput"' |
  sudo tee /etc/udev/rules.d/60-control-panel-keys.rules >/dev/null
sudo modprobe uinput 2>/dev/null || true
say "3/5  Permission to use the Car Thing on USB"
echo 'SUBSYSTEM=="usb", ATTR{idVendor}=="18d1", ATTR{idProduct}=="4e40", MODE="0660", TAG+="uaccess"' |
  sudo tee /etc/udev/rules.d/60-car-thing.rules >/dev/null
if sudo udevadm control --reload 2>/dev/null; then
  sudo udevadm trigger --name-match=uinput 2>/dev/null || true
  sudo udevadm trigger --subsystem-match=usb --attr-match=idVendor=18d1 2>/dev/null || true
  sudo udevadm settle --timeout=5 2>/dev/null || true
fi
if [ -w /dev/uinput ]; then ok "Keys work now"; else warn "Restart the computer. Then keyboard shortcuts work."; fi

say "4/5  Control Panel app"
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
ZIP=$TMP/$ID.zip
if grep -q '^__ZIP__$' "$SELF"; then sed '1,/^__ZIP__$/d' "$SELF" | base64 -d > "$ZIP"
else
  found=$(ls -t "$(dirname "$SELF")"/$ID-v*.zip "$(dirname "$SELF")"/../dist/$ID-v*.zip 2>/dev/null | head -1 || true)
  if [ -n "$found" ]; then cp "$found" "$ZIP"; else rm -f "$ZIP"; fi
fi

# DeskThing keeps its data in ~/.config. The list of apps is apps.json.
DATA=""
for d in "${XDG_CONFIG_HOME:-$HOME/.config}"/{deskthing,DeskThing}; do
  if [ -d "$d" ]; then DATA=$d; [ -f "$d/apps.json" ] && break; fi
done
running() { pgrep -u "$(id -u)" -i '^deskthing' >/dev/null; }
manual() {
  local dl; dl=$(xdg-user-dir DOWNLOAD 2>/dev/null || true); dl=${dl:-$HOME/Downloads}
  mkdir -p "$dl"; cp "$ZIP" "$dl/$ID.zip"
  warn "$1 In DeskThing, use Downloads > Add App > Upload Local File, and select $dl/$ID.zip"
}
if [ ! -f "$ZIP" ]; then warn "The app zip file is not here. Download install-ubuntu.sh from the GitHub release."
elif [ -z "$DATA" ]; then manual "DeskThing has no data on this computer. Install it from https://deskthing.app and start it one time."
else
  if running && [ -t 0 ]; then read -rp "  Quit DeskThing (also from the tray). Then press Enter. " _ || true; sleep 1; fi
  if running; then manual "DeskThing is still open."
  else
    python3 -I - "$ZIP" "$DATA" "$ID" <<'PY'
import json, os, shutil, sys, time, zipfile
src, data, app = sys.argv[1:]
listing = os.path.join(data, 'apps.json')
apps = {}
if os.path.exists(listing):
    with open(listing, encoding='utf-8') as f: apps = json.load(f)   # stop here if it is damaged
    shutil.copy2(listing, listing + '.before-control-panel')
target = os.path.join(data, 'apps', app)
new = target + '.new'
shutil.rmtree(new, ignore_errors=True)
with zipfile.ZipFile(src) as z: z.extractall(new)
with open(os.path.join(new, 'manifest.json'), encoding='utf-8') as f: manifest = json.load(f)
shutil.rmtree(target, ignore_errors=True)
os.rename(new, target)
entry = {'enabled': True, 'prefIndex': 10, **apps.get(app, {})}
entry.update(name=app, running=False, timeStarted=0, manifest=manifest, meta={
    'version': '0.0.0', 'verified': False, 'verifiedManifest': False, 'updateAvailable': False, 'updateChecked': False})
apps[app] = entry
with open(listing + '.tmp', 'w', encoding='utf-8') as f: json.dump(apps, f, indent=2)
os.replace(listing + '.tmp', listing)
print('  \033[32mOK\033[0m  Control Panel', manifest['version'], 'is in DeskThing')
PY
  fi
fi

say "5/5  Editor shortcut on this computer"
BIN=$HOME/.local/bin/control-panel-editor
APPS=${XDG_DATA_HOME:-$HOME/.local/share}/applications
ICONS=${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/scalable/apps
mkdir -p "$(dirname "$BIN")" "$APPS" "$ICONS"
cat > "$BIN" <<'SH'
#!/bin/sh
# Opens the Control Panel editor. DeskThing must run.
url=$(cat "$HOME/.deskthing-control-panel/editor-url" 2>/dev/null)
if [ -n "$url" ] && curl -fs -m 3 -o /dev/null "$url"; then exec xdg-open "$url"; fi
msg="Start DeskThing and make sure that the Control Panel app runs. Then try again."
notify-send "Control Panel" "$msg" 2>/dev/null || echo "$msg"
exit 1
SH
chmod +x "$BIN"
cat > "$ICONS/control-panel-editor.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="-6 -6 36 36" fill="none" stroke="#ffb02e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="-6" y="-6" width="36" height="36" rx="8" fill="#0c0e11" stroke="none"/><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><circle cx="17.5" cy="6.5" r="3.5"/><path d="M17.5 14v7M14 17.5h7"/></svg>
SVG
cat > "$APPS/control-panel-editor.desktop" <<DESK
[Desktop Entry]
Type=Application
Name=Control Panel Editor
Comment=Design the Car Thing screen
Exec="$BIN"
Icon=control-panel-editor
Categories=Utility;
DESK
update-desktop-database "$APPS" 2>/dev/null || true
ok "\"Control Panel Editor\" is in your app menu"

if [ ${#WARN[@]} -eq 0 ]; then say "Done. Start DeskThing, then open Control Panel Editor."
else say "Done, but look at this:"; printf '  - %s\n' "${WARN[@]}"; fi
exit 0
