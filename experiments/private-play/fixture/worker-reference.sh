#!/bin/bash
set -euo pipefail
umask 077
export DISPLAY=:93
export GST_PLUGIN_SYSTEM_PATH_1_0=/fixture/gst/plugins GST_PLUGIN_PATH_1_0='' GST_REGISTRY=/data/private-bridge/gst-registry.bin GST_REGISTRY_FORK=no
export MCH_PLAY_TRACE=1
export GIO_USE_PROXY_RESOLVER=dummy GSETTINGS_BACKEND=memory GST_DEBUG=1
[[ $(cat /data/MCH_LATENCY_FIXTURE) = mc-headless-private-play-v1 ]] && [[ $(ls /sys/class/net) = lo ]]
case ${MCH_WORKER_SOURCE:-fixture-x11} in fixture-x11|color-bars) :;; *) exit 2;; esac
exec /fixture/gst/ld-linux-x86-64.so.2 --library-path /fixture/gst/lib /fixture/gst/mch-native-whep-fixture "${MCH_WORKER_SOURCE:-fixture-x11}"
