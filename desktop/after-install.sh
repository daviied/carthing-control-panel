
# ---- Car Thing Control Panel: use the new device permissions now
if [ -d /run/udev ] && hash udevadm 2>/dev/null; then
  modprobe uinput 2>/dev/null || true
  udevadm control --reload 2>/dev/null || true
  udevadm trigger --name-match=uinput 2>/dev/null || true
  udevadm trigger --subsystem-match=usb --attr-match=idVendor=18d1 2>/dev/null || true
fi
exit 0
