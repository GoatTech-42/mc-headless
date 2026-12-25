#!/usr/bin/env bash
# Starts the shared hardware-GL Xorg display used by externalDisplay renderer configs.
# Run as root after boot: rendered-hardware-display.sh
# Renderer config fields: "display": 275, "externalDisplay": true, "displayAuth": "/tmp/mch-hw-Xauthority".
set -euo pipefail

DISPLAY_NUM="${MCH_HW_DISPLAY:-275}"
FB="${MCH_HW_FB:-768x432}"
SCALE="${MCH_HW_SCALE:-0.48}"
MODE="${MCH_HW_MODE:-1600x900}"
BUS_ID="${MCH_HW_PCI:-PCI:0:2:0}"
OUTPUT="${MCH_HW_OUTPUT:-eDP-1}"
AUTH="${MCH_HW_XAUTHORITY:-/tmp/mch-hw-Xauthority}"
CONF="${MCH_HW_XORG_CONF:-/tmp/xorg-hw.conf}"
LOG="${MCH_HW_XORG_LOG:-/tmp/xorg-hw.log}"
OWNER="${MCH_HW_OWNER:-luke}"

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root so Xorg can open /dev/dri." >&2
  exit 1
fi

if ! pgrep -f "Xorg :${DISPLAY_NUM}( |$)" >/dev/null; then
  if [ ! -s "$AUTH" ]; then
    cookie="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
    xauth -f "$AUTH" add ":${DISPLAY_NUM}" . "$cookie"
    chown "${OWNER}:${OWNER}" "$AUTH"
    chmod 600 "$AUTH"
  fi
  cat >"$CONF" <<EOF
Section "ServerFlags"
    Option "AutoAddDevices" "false"
    Option "AutoEnableDevices" "false"
EndSection
Section "Device"
    Identifier "Intel"
    Driver "modesetting"
    BusID "${BUS_ID}"
    Option "AccelMethod" "glamor"
EndSection
Section "Screen"
    Identifier "Screen0"
    Device "Intel"
    Monitor "Monitor0"
    SubSection "Display"
        Modes "${MODE}"
    EndSubSection
EndSection
Section "ServerLayout"
    Identifier "Layout0"
    Screen "Screen0"
EndSection
EOF
  setsid /usr/lib/xorg/Xorg ":${DISPLAY_NUM}" -config "$CONF" -auth "$AUTH" -nolisten tcp -noreset >"$LOG" 2>&1 &
  for _ in $(seq 1 30); do
    runuser -u "$OWNER" -- env DISPLAY=":${DISPLAY_NUM}" XAUTHORITY="$AUTH" xdpyinfo >/dev/null 2>&1 && break
    sleep 0.2
  done
fi

runuser -u "$OWNER" -- env DISPLAY=":${DISPLAY_NUM}" XAUTHORITY="$AUTH" \
  xrandr --fb "$FB" --output "$OUTPUT" --mode "$MODE" --scale "$SCALE"
runuser -u "$OWNER" -- env DISPLAY=":${DISPLAY_NUM}" XAUTHORITY="$AUTH" \
  glxinfo -B | grep -E 'Accelerated|OpenGL renderer'
