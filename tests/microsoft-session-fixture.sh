#!/usr/bin/env bash
# Usage: JAVA_HOME=/path/to/jdk-21 bash tests/microsoft-session-fixture.sh /path/to/headlessmc-launcher-wrapper-2.10.0.jar
# The jar is read only. The fixture overrides every auth request without contacting a service.
set -euo pipefail
wrapper="$(realpath "${1:?Pass a HeadlessMC 2.10.0 wrapper jar}")"
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
export FIXTURE_DIR="$work"
python3 - "$wrapper" <<'PY'
import os, pathlib, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    assert b'Implementation-Version: 2.10.0' in z.read('META-INF/MANIFEST.MF')
    pathlib.Path(os.environ['FIXTURE_DIR'], 'launcher.jar').write_bytes(z.read('headlessmc/headlessmc-launcher.jar'))
PY
"${JAVA_HOME:+$JAVA_HOME/bin/}javac" -cp "$work/launcher.jar" -d "$work" auth/MicrosoftSession.java tests/MicrosoftSessionFixture.java
"${JAVA_HOME:+$JAVA_HOME/bin/}java" -cp "$work:$work/launcher.jar" MicrosoftSessionFixture
