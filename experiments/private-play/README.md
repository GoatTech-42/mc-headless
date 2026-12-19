# Private Play prototype

**Status: experiment only. Do not wire this into the dashboard or deploy it to a server.** This directory is independent of the normal container entrypoint and GitHub workflows. It tests Minecraft Java **1.21.11**, Fabric Loader **0.20.1**, and Java **21**. It does not test the repository's default 26.3 profile or a real Minecraft account.

The fixture runs an offline Creative world in Xvfb, at 640x360 and a 30 FPS target. A single Rust process owns the GStreamer pipeline and WHEP session. It starts only in Play; Widgets has no encoder or peer. Chromium plays the real video track. A separate same-origin WebSocket carries bounded relative mouse movements and keyboard/button transitions. There are no published ports, no STUN or TURN, and no public web path. The browser is on the same machine, in the fixture's loopback network namespace but outside the game CPU and RAM limits. This is not a WAN test, an optical-latency measurement, or proof that it feels native on a real desktop.

- `native/baseline` and `web/baseline`: measured reference worker and UI. These are a GStreamer implementation using the established x264 encoder, not a new codec and not the prior FFmpeg benchmark.
- `native/experiment`, `web/experiment`, `mods/render-notify` and `mods/fabric-look`: optional experiment branches. Keep them out of the reference match. See [RESULTS.md](RESULTS.md) for what was actually exercised.
- `fixture`: offline course, X11 controls, resource sampler, and worker launch guards.
- `manifests`: exact public mod artifact URLs and SHA-256 values, plus the base runtime receipt. All dependency binaries and Minecraft assets must be supplied separately; this directory redistributes none.
- `evidence` and `analysis`: measured summaries, selected raw columns, and the scoring scripts. Source IDs count genuine game renders. Encoded buffers and browser video callbacks are not interchangeable with them.

Start with [RUNBOOK.md](RUNBOOK.md). See the [feasibility closeout](../../docs/play-feasibility.md) and [technical results](RESULTS.md). A failed or unmeasured gate keeps Widgets as the only release mode. Publishing this source to GitHub is not approval to turn on Play anywhere.
