#!/bin/bash
set -euo pipefail
umask 077
[[ $(cat /data/MCH_LATENCY_FIXTURE) = mc-headless-private-play-v1 && $(ls /sys/class/net) = lo && "${DISPLAY:-}" = :93 ]]
root=/data/private-bridge
[[ -d "$root" && $(stat -c '%a' "$root") = 700 && ! -L "$root" ]]
read -r -a cfg < /fixture/node/media-experiment.cfg
[[ ${#cfg[@]} = 3 && "${cfg[0]}" =~ ^(reference|avc3|idr10)$ && "${cfg[1]}" =~ ^[a-z0-9-]{3,38}$ && "${cfg[2]}" =~ ^(poll|render-notify)$ ]]
export MCH_PLAY_TRACE=1 MCH_PLAY_EXPERIMENT_MATCH_QUEUE=1 MCH_PLAY_MEDIA_EXPERIMENT="${cfg[0]}" MCH_PLAY_CAPTURE_EXPERIMENT="${cfg[2]}"
export GST_PLUGIN_SYSTEM_PATH_1_0=/fixture/gst/plugins GST_PLUGIN_PATH_1_0='' GST_REGISTRY="$root/gst-registry-exp-${cfg[1]}.bin" GST_REGISTRY_FORK=no
export GIO_USE_PROXY_RESOLVER=dummy GSETTINGS_BACKEND=memory GST_DEBUG=1
runner=(/fixture/gst/ld-linux-x86-64.so.2 --library-path /fixture/gst/lib /fixture/gst/mch-native-whep-capture-exp)
if [[ $# = 1 && "$1" = --preflight-registry ]];then
 [[ ! -e "$GST_REGISTRY" ]]; exec "${runner[@]}" --preflight-registry
fi
[[ $# = 0 ]];exec "${runner[@]}" fixture-x11
