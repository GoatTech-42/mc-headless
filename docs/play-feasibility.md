# Browser Play feasibility

Benchmarked December 19, 2026. Status: **experimental, not ready to enable in production**. The browser can display and control the existing Minecraft client in a private test fixture, and switching back to Widgets can stop the media session without disconnecting the local game. This is not yet a claim of consistent real-time performance, complete vanilla input parity, or WAN support.

## Architecture under test

- The same Minecraft Java Edition 1.21.11 client runs on Fabric with a dedicated Xvfb display. No alternate game client or new game-network protocol is needed.
- A Rust media worker captures the display, configures a low-latency H.264 encoder (GStreamer/x264), and serves one WebRTC viewer using `rswebrtc` WHEP. Video and input use separate channels. The reference captures on a timer. A second experimental path takes a fresh snapshot after a render notice with a capacity-one handoff. Neither path is a validated production default.
- Browser pointer lock sends relative mouselook through an authenticated dashboard control path to the local game bridge. Keep that bridge and media administration private. Bind a controller to one game session/generation. Release held input on lock loss, tab blur, expired lease, media stall, Widgets switch, or socket loss. A one-click or look smoke test does not cover all input behavior.
- Widgets are the default; they do not require an encoder or WebRTC session. Stopping the video and releasing controls must not stop the game. A running game can still consume substantial CPU with video off, so don't read "Widgets" as "game suspended."

## Reproduce a fair test

Use a disposable local world with a synthetic fixture user. Keep game network egress off. Use an isolated listener and do not use saved account credentials, production data or production routing. Hold the total game + display + media cgroup at 2 CPU and 3 GiB, 2 GiB Java heap. Keep the browser observer outside that cgroup. Set 640×360, 30 FPS, fixed rendering settings. Match game version, graphics (`Fancy`, 16 render distance, 12 simulation distance in this comparison), world seed, input replay, and capture profile; use a fresh local-world copy between cold runs. Report any route divergence after applying the same replay.

Warm up the game, then run a five-minute course with first-person turns/strafing, visible entities, travel into fresh chunks and return. Run render-only and browser Play, then confirm the same running world and zero worker/peer after switching back to Widgets. Repeat Play on the same workload. Report render stamps, encoder ingress, and browser distinct presentation separately; a 30 FPS transport can still repeat a stale game frame.

Minimum private test gate:

- 28 distinct rendered IDs observed at the browser in at least 285 of 300 one-second motion windows, with no 200 ms or longer verified no-fresh-frame gap.
- At least 100 clean, signed pointer-look probes with visible movement in the expected direction, median ≤80 ms and p95 ≤120 ms from initial browser event timestamp to the estimated presentation of the first responding video frame. Record misses. This is not an optical input-to-photon measurement.
- Normal held and tap inputs work and clear on interruption. Actual Widgets transitions keep the world connected and stop worker/peer; clean cold starts connect reliably, and deliberately induced failures fail safely without arming controls. Log runtime CPU, throttle periods, memory, swaps and OOM. Note any browser observer losses and validate estimates before drawing conclusions.

## Matched render and Play results

| Test | Stock | Six-mod candidate |
| --- | --- | --- |
| Matched render-only motion windows qualifying | 229/300 | 285/300, exactly the minimum |
| Matched render-only CPU median (200% quota) | 175% | 130% |
| Matched render-only throttled cgroup periods | 23.5% | 9.7% |
| Matched render-only RAM median | 1,534 MiB | 2,136 MiB |
| First matched Play motion windows qualifying | 36/300 | 85/300; 284/300 even with a deliberately generous correction for missing observations |
| First matched Play median distinct presented FPS | 24 | 26 |
| Second Play motion windows qualifying | 1/300 | 11/300 |
| Second Play median distinct presented FPS | 21 | 23 |

The candidate is a tested bundle of Entity Culling, FerriteCore, ImmediatelyFast, Krypton, Lithium and Sodium. Lower CPU use and improved cadence are bundle-level observations, not a claim about one specific mod. The candidate passed render-only at the cutoff but had a roughly 200 ms browser gap at the entity-lane turn on both actual Play runs. The stock variant failed both sustained Play runs and had 146 ms median, 192 ms p95 camera response on the separately instrumented 100-input look test. The candidate improved to 113 ms median and 157 ms p95 over 99 visible responses, with one missed response out of 100 clean inputs. That still misses the 80/120 ms gates. x264 itself was about 1 ms median and 2.2 ms p95 in that test. Don't equate encoder throughput with delivered views or assign camera latency to encoding alone.

The unchanged candidate repeats had similar CPU and throttle readings, but browser receive-to-presentation median moved from about 22 ms to 37 ms. Do not assume that lower render CPU stabilizes browser presentation. The first matched candidate run fed x264 9,000 buffers, but only 8,510 had new source IDs; the browser observer saw 7,754.

## Render-notified capture experiment

The comparison held game settings, the mod bundle, and the media runtime constant; only the capture configuration changed. The render-notified run completed the 300-second course. The timer-polling control ended after about 67 seconds when stale video correctly disarmed input, stopped media and returned to Widgets while the game kept rendering. Because that control did not finish, the full-course counts below are **not** a paired before/after result.

- The scored encoder ingress accepted 8,743 consecutive distinct source IDs with no duplicated or skipped ID increments and monotonic presentation timestamps. The worker rejected one stale notice outside the scored sequence. Median render-to-snapshot time was 0.87 ms (p95 1.58 ms); encoder ingress cleared the per-window frame target in 279/300 windows.
- The browser observer counted at least 28 distinct presented frames in 70/300 windows, median 25 distinct FPS. Even a generous assumption that every missed observation could favor the result gives at most 282/300 qualifying windows. The source-ID observer confirmed no ≥200 ms gap in this run, while WebRTC receiver stats separately reported a 204 ms freeze. These measurements are not interchangeable.
- The dedicated look test improved from 114.1/164.1 ms (median/p95) with polling to 89.7/131.7 ms with render notifications. Both arms produced 99 visible responses out of 100 clean inputs; the missed response was retained. The notification path is faster but still misses the 80/120 ms and all-responses gates. The warm WHEP answer was ready about 4.36 seconds after starting Play; the separate cold codec-discovery failure is unresolved.

## Release decision

Keep Widgets as the default. Keep Play, Rust streaming and the render-notified path experimental and opt-in only in a private fixture. The tests proved the underlying game's real browser stream, correctly directed pointer-lock movement and media cleanup without a game disconnect. They did not prove fully reliable normal controls, a complete cold-start experience, remote play or native-feeling performance under the tested two-CPU profile. Publish the experiment and test results for review without enabling it. If work resumes, qualify both source cadence and final browser presentation, reduce delayed or skipped rendered responses, and retest safe input release and cold startup before considering wider availability.

References: [ximagesrc](https://gstreamer.freedesktop.org/documentation/ximagesrc/), [x264enc](https://gstreamer.freedesktop.org/documentation/x264/), [Rust WHEP sink](https://gstreamer.freedesktop.org/documentation/rswebrtc/whepserversink.html), [browser video timing](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback).
