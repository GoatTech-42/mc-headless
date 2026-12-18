# mc-headless

A Docker-packaged HeadlessMC client with a web dashboard and MineScript scripts. It runs a Minecraft client without a physical display, using Xvfb and software rendering. The dashboard handles connecting, disconnecting, logs and controls. A separate staging workspace manages mod profiles and config bundles.

This is a self-hosted project, not a hosted service. Each installation has **one shared dashboard password**, not user accounts. A friend who wants their own password should run their own instance with separate data volumes. Do not share Minecraft account credentials or reuse another person's game-data volume.

## Before you install

- Use a Linux Docker host with Git and internet access for the image, game and mod downloads.
- Game login needs your own Microsoft account with access to Minecraft Java Edition. Dashboard-only testing does not need a game login.
- Test on a server you control or one that permits these scripts. Delays and randomized movement do not make automation ban-safe. Read the server's rules before joining.
- Start with local-only access. The dashboard exposes basic process and sign-in status without authentication. Do not port-forward an unconfigured instance.

### Version caveat

The launched version is set by `VER` in `entrypoint.sh` (currently `fabric:26.3`). Just before launching, the entrypoint writes it to `$HMC_HOME/launch-version`, and the dashboard's `/api/health` and `/api/status` report that file. If the file is missing (dashboard run standalone, or game not yet launched) they report `unknown`. The file records what was requested at last boot, so it can be stale and is not proof the game is running. Check the game/launcher logs. Some Dockerfile text is still unverified about Java compatibility.

`MC_GAME_VERSION` selects both the Fabric launcher and a matching pinned mod profile. The default is `26.3`; use `MC_GAME_VERSION=1.21.11` for the other profile, with a separate game directory or data volume. The Docker build pins the HeadlessMC wrapper image and Java 25 runtime. The 26.3 profile selects Java 25; the 1.21.11 profile selects Java 21. Dashboard health is not evidence that a Minecraft JVM launched.

On startup, the downloader uses the public artifact URL, byte length, and SHA-256 in [`mods/lock.json`](mods/lock.json). It verifies cached jars and stages missing ones before placing them in the mods folder. It does not overwrite existing jars or remove your custom mods. Move older builds of the pinned mods out of the folder or use a fresh volume first. You can fetch a profile without starting Minecraft: `python3 mods/fetch.py --profile 1.21.11 --directory /path/to/mods`.

## Install your own instance

```sh
git clone https://github.com/GoatTech-42/mc-headless.git
cd mc-headless
docker build -t mc-headless .
docker run -d --name mc-headless --restart unless-stopped \
  --cpus=2 --memory=3g \
  -p 127.0.0.1:4202:3000 \
  -v mc-data:/data \
  -v mc-dashboard:/app/data \
  mc-headless
```

The CPU and memory values are starting limits, not a guarantee that every game version fits. Keep caps in place and watch `docker stats mc-headless`. The Java heap defaults to `1280M`; the total container also includes Node, Xvfb and native rendering memory.

Open `http://localhost:4202`. On a fresh data volume, choose **Create password**, enter a password of 12-256 characters and confirm it. The dashboard saves a hash and logs you in immediately. No container restart is needed. Already-configured instances show **Log in** instead.

On a remote Docker host, leave the loopback binding in place and use an SSH tunnel:

```sh
ssh -N -L 4202:127.0.0.1:4202 your-user@your-host
```

Then open `http://localhost:4202` on your computer. Replace the SSH user/host with your own. Set the password before considering remote access. For remote access, put the entire dashboard behind a trusted HTTPS/auth gateway, including the nominally public API routes; the built-in password alone does not hide them.

### Two separate logins

1. **Dashboard password:** controls this installation. It is stored as a scrypt hash in `/app/data/dashboard-password.hash`.
2. **Microsoft device login:** authorizes the game account. Sign in to the dashboard first, then choose Sign in with Microsoft. Follow the link and enter the one-time code on Microsoft's site. The game waits at the menu after sign-in; choose Join explicitly when you want to connect. Do not send your Microsoft password to this app.

While disconnected, use Add account and Switch to change Minecraft profiles. Adding a second profile does not switch accounts automatically. Choose another profile before removing the active one, unless it is the only one saved. If Microsoft revokes an account's refresh token, switch to that profile and use Sign in again. A network failure is retried when parked and does not remove the account. Changing or refreshing the active account may restart the parked client, without joining a server.

The authenticated `/api/login-code` returns 404 when no code is pending. If login expires, request a new code from the dashboard. Do not share device codes. Profiles and a 2.10 launcher-compatible selection are stored on the launcher volume under `HMC_HOME`; protect that volume and any backups like a password. On first start with an existing supported store, the dashboard migrates saved sessions and preserves the previously active Minecraft profile. This requires the legacy HeadlessMC 2.10.0 wrapper image.

## Check the installation

```sh
curl -fsS http://localhost:4202/api/health
curl -fsS http://localhost:4202/api/auth-check
docker logs --tail 100 mc-headless
docker stats --no-stream mc-headless
```

Health returns a JSON object with `status`, `mc` and `port`. It proves only that Node is serving HTTP. `auth-check` returns `authed` and `configured`. Before setup they are both false. After setup, `configured` stays true; `authed` depends on the requesting browser's session cookie.

`/api/status` reports process detection, a login-marker flag and recent entrypoint logs. `running: true` is not confirmation that the client joined a server. Verify a join in game logs or on your test server.

## Using the dashboard

- **Connect:** enter your permitted server's hostname or IPv4 address and port (default 25565). This saves `/data/server.target` and queues a live connect command. It does not restart the container. Hostnames/IPv4 are supported; IPv6 literals are not accepted by the API.
- **Disconnect:** queues a disconnect command. It does not stop the container or prevent future reconnects from an already-running integration.
- **Movement:** forward/back/left/right are 600 ms taps, jump is 400 ms and sneak is 800 ms. Stop releases those movement keys.
- **Look:** the current yaw/pitch API logs the requested orientation but does not send a working look command to the game. Do not mistake its `ok` response for a real turn.
- **Chat:** queues a launcher `msg` command, with a 256-character maximum. In-game signed-chat compatibility is not established; check the game log rather than relying on the success toast.
- **Start AFK:** enables a MineScript autorun and disconnects/rejoins after eight seconds. The bundled script looks upward, then holds sneak, attack and use. It is not passive idle and may interact with your world. Use only where allowed.
- **Stop AFK:** removes that autorun and disconnects to stop the running job. Reconnect manually when ready. Movement Stop does not replace Stop AFK.
- **Telemetry:** requires the `telemetry.py` script running in a world. Copying it into the image does not start it. `/api/telemetry` returns an explicit `status`: `live` (newest sample is 10 seconds old or less, with the readings), `stale` (older than that; no readings are returned) or `unavailable` with a `reason` (for example `not-joined`, `no-sample-since-join`, `invalid-sample`, `future-timestamp`, `previous-session`, `no-player-data`). Only samples logged after the latest join marker (lifecycle log lines, not chat) in `latest.log` count, and a stopped game process always reads as unavailable. Values the script could not read are `null`, not zero. `/api/scripts` reports `desired` (autorun configured) separately from `observed` (`running` only with a fresh `SCRIPTBEAT` heartbeat logged after the latest join, otherwise `unknown`); `active` now means observed running.

MineScript scripts are copied from `/app/scripts` into `/data/.minecraft/minescript` on each boot. Image copies overwrite scripts with the same name. Installed scripts are read-only in the dashboard; the script library saves changes as inert drafts only. `afk` and `telemetry` are the only names accepted by `/api/script`. Starting either script schedules a rejoin; plan for the interruption.

The authenticated Camera shows the latest in-world screenshot and refreshes it once per minute while a world is active. It keeps no history. The Logs view shows at most 20 Minecraft lines from the current launch; it does not delete on-disk logs.

## Configuration and persistent data

| Setting | Default | What it changes |
| --- | --- | --- |
| `MC_XMX` | `1280M` | Game JVM heap. `JAVA_XMX` is not the entrypoint's heap setting. |
| `HMC_SKIP_LOGIN` | `0` | `1` bypasses the wait for a saved profile, but does not supply an account. |
| `MC_GAME_VERSION` | `26.3` | Fabric game and mod profile: `26.3` or `1.21.11`. |
| `HMC_HOME` | `/data` | Launcher home, target and command file. |
| `MC_GDIR` | `/data/.minecraft` | Game directory and scripts. |
| `MC_LOGS` | `/data/logs` | Dashboard's log-reading directory. Entrypoint logs remain under `HMC_HOME/logs`. |
| `DASH_DATA` | `/app/data` | Password hash, sessions, login guard and integration state. |
| `DASHBOARD_PASSWORD` | unset | Initial hash seed only if no valid hash already exists. Minimum eight characters for this legacy path; prefer the first-run form and a long unique password. |
| `PORT` | `3000` | Standalone Node listener; Docker entrypoint explicitly sets it to 3000. Change the host mapping instead. |

Keep the default paths unless you have checked every component. In particular, `scripts/apikey.py` has a fixed `/data/.minecraft/minescript` path.

Persist **both** volumes: `/data` contains account/game data and logs; `/app/data` contains dashboard credentials and sessions. Docker's anonymous volume behavior is not a reliable replacement for naming and tracking the dashboard volume.

An existing hash takes priority over `DASHBOARD_PASSWORD`. Changing that environment variable is not a password reset. The first-run form cannot change a configured instance's password, and there is no self-service reset or per-user signup. An installation owner can stop their own container and deliberately reset its authentication storage; preserve backups and never delete another person's volumes to obtain access.

The launcher enforces lean graphics settings on each boot (10 FPS, low render/simulation distance, no shadows/clouds). Software rendering still uses CPU, including on disconnected screens. Keep Docker resource limits.

## Mods, profiles, and config in the dashboard

The same console is available for `26.3` and `1.21.11` when a private drafts worker is configured. Sign in with the existing dashboard login, then open **Mods** or **Config**. Use the version picker to edit either supported version without switching the running game. Each draft profile belongs to one version. **1.21.11 AFK** is a built-in, read-only reference to the existing 1.21.11 launch setup, not a copy, and selecting it here does not start or switch anything. The library rejects a JAR that declares an incompatible version. It cannot check every dependency or certify a mod’s behavior. Files without a declared Minecraft requirement are marked as such. Selecting a profile or saving config only changes drafts; nothing installs, launches, or restarts Minecraft. The launcher’s pinned MineScript, paths and existing scripts are unchanged. Old installed mods do not need to be moved, enrolled, or re-uploaded; the new draft library does not manage those files.

In **Scripts**, pick a saved draft profile. Load a small UTF-8 `.py` file or write text, then save a draft. It can keep three previous revisions. Saving, restoring or selecting a profile never runs a script and never changes the existing MineScript folder. **Display settings** stores two independent choices on the current browser: show DonutSMP money from the existing fresh scoreboard reading, and show XP. XP is marked unavailable in this build because the current verified telemetry has no XP reading. The Overview widgets can be hidden separately. Its launcher version means “last requested,” not proof of what the game has loaded.

The dashboard talks to a separate, non-root helper through an owner-controlled Unix socket. It authorizes requests with the existing dashboard session but sends no session cookies or dashboard credentials to the worker. In this mode the worker has **no approval, export or activation endpoint**. It has no game or account mounts; uploads are not Minecraft’s mods directory. Disconnect the worker to stop draft access without changing any game state.

Setup for an authorized operator:

- Build `Dockerfile.admin-worker` from this reviewed source. Run the worker as UID/GID `10001:10001` with `--network none`, `--cap-drop ALL`, no privilege escalation, a read-only root, and suitable memory, process and disk limits. Mount only its own persistent private draft directory (`MC_ADMIN_DATA`, mode `0700`), and a dedicated socket directory (worker owner/group, mode `0750`). No game, display, external network, dashboard-data or account mounts. The worker creates the mode-`0660` socket at `MC_ADMIN_SOCKET`.
- Add a read-only mount of **only the socket directory** to the regular dashboard and set its `MC_ADMIN_SOCKET` and exact external `MC_ADMIN_ORIGIN` (HTTPS unless loopback). Keep the current `MC_GAME_VERSION` unchanged. Do not change the launcher command or routing. If the socket is unavailable, only the draft API returns unavailable; existing game controls remain separate. Do not restart or replace a running account/game process to wire the worker without checking the interruption risk first.
- Enroll reviewed, nonsecret config copies in the worker only. Use `MC_ADMIN_CONFIG_ALLOWLIST_26_3` and `MC_ADMIN_CONFIG_ALLOWLIST_1_21_11` for semicolon-separated exact config paths. After the worker has initialized its private directory, an operator can seed a copy at `MC_ADMIN_DATA/<version>/admin/baselines/<version>/<path>`. The workspace owns these copies, and never reads the game’s files or account data. `options.txt` has a safe default; protected rendering settings stay fixed. Draft catalogs, uploaded bytes, and config revisions are separate for each version.

## Stage mods and config without touching your game

Run an **independent, private staging workspace**. The normal launcher never reads its uploads, drafts, or approvals, including after a crash or account restart. Do not add staging mode to a running game or start it through the normal game entrypoint.

1. In a checkout with `npm ci` complete, start `node server.js` in a separate process or container as a non-root user. Create separate absolute directories, owned by the staging user with mode `0700`, for `DASH_DATA`, `HMC_HOME`, `MC_GDIR` and `MC_LOGS`. The last three must stay empty. Start with fresh dashboard storage, not an existing password or session volume. Mount no existing game, scripts, account stores, or display socket. Set `MC_ADMIN_WORKSPACE=staging`, `DASH_BIND=127.0.0.1` and `MC_ADMIN_ORIGIN=http://127.0.0.1:3000` for a local setup, or use the exact HTTPS origin behind a private reverse proxy that shares the staging process’s loopback interface. Non-loopback binds are refused. Privately seed `DASHBOARD_PASSWORD` (at least 12 characters) for the first boot, then remove it from the process environment after the hash has been saved. Staging refuses to start without an existing or seeded password. Microsoft accounts, game controls, logs and renewal are off in staging.
2. **Mods:** upload a client-compatible Fabric JAR to the private library, create a named profile, and select an exact draft revision. Uploads limit archives to 24 MiB, validate bounded archive metadata and preserve the pinned Fabric baseline. Storage and inspection do not execute a JAR or certify its behavior. A profile can hold a replacement upload without overwriting the old archive; archive and restore unused JARs from the library.
3. **Config:** `options.txt` starts from the workspace's resource-safe template. To enroll a mod file, set `MC_ADMIN_CONFIG_ALLOWLIST` to exact paths separated by semicolons, such as `config/example.json;config/example.properties`. You can place a reviewed, sanitized, nonsecret baseline copy at `DASH_DATA/admin/baselines/<MC_GAME_VERSION>/<path>` or create the draft without a copy. Only `options.txt` and enrolled UTF-8 JSON, TOML and `.properties` files are viewable. The editor does not read or edit the running game's files. Game-managed graphics options stay fixed, and a previous revision can be restored as a draft. Never enroll a file with credentials or private data; filenames and format aren't a secret detector.
4. **Review bundle:** the dialog lists exact JAR hashes and config revisions for the selected Minecraft version and asks for the dashboard password again. Approval builds a complete private generation and publishes its ID and SHA-256 fingerprint. It does not start or restart a game. Previous approved generations are kept. If a baseline or draft changes, review the new fingerprint before approving. The workspace caps archive storage at 256 MiB and approved generations at six / 512 MiB; archive older private generation directories with the operator before filling the workspace. Keep `approved.json` and the generation it points to. If `admin/write.lock` remains after a killed process, confirm all workspace processes are stopped and inspect storage before removing the stale empty lock directory. Two upload scratch files cap concurrent disk usage, and abandoned slots from a killed process may be removed only after verifying all staging processes and inspectors are stopped.
5. On a **separate non-root runner**, with no network access, no dashboard or account mounts, and its own fresh persistent scratch path, transfer only the intended approved generation to a read-only location. Confirm the exact version, ID and fingerprint. Run `python3 -I mods/admin-import.py --bundle <read-only-generation> --runner-versions <new-runner-root> --id <approved-id> --fingerprint <approved-fingerprint> --game-version <version> --locked-mods <verified-baseline-jars>`. The importer checks the pinned JARs and every overlay before publishing a new directory. It never changes an existing generation or launches Minecraft. `--overlay-only` is for reviewing a bundle without installing the locked JARs, and does not produce a complete game directory. Point a separately provisioned, offline, least-privileged game at the exact generation only after you trust its mods. To roll back, use a previously approved generation on the isolated runner rather than rewriting a current game folder.

## Read-only API example

The browser manages its own `mch_session` cookie after login. For local tooling, supply a cookie jar that you obtained through your own authenticated session, keep it private and do not commit it:

```sh
curl -fsS -b ./private-cookies.txt \
  'http://localhost:4202/api/logs'
curl -fsS -b ./private-cookies.txt \
  http://localhost:4202/api/telemetry
```

Protected routes return 401 without a valid cookie. Sessions last 30 days; logout removes the current session. Five failed logins from one IP lock it out for 15 minutes; the guard persists across restarts. `429` responses include `retry_after_sec`.

`GET /api/health`, `/api/status` and `/api/auth-check` do not require a cookie. Login, logout and first-run setup are also reachable before login. Setup is disabled once a hash exists and cannot overwrite it.

## Optional key-revival integration

The repository also contains a service-token integration for requesting an in-game API key. It is not needed to install or use the dashboard. A revival request changes autorun configuration, disconnects/reconnects to the saved target, runs movement and `/api`, and sends a captured key to an internal callback. It can interrupt an active session. It has a 20-minute result timeout, a four-hour success cooldown and a 30-minute failure cooldown.

Do not enable or trigger it on someone else's account or on a server that forbids it. Randomized delays are not a ban-prevention guarantee. Keep the generated service token, result files and callback data private. The service token authenticates revival endpoints only, not dashboard login.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Fresh install asks for a password but has no create option | Update the image from this repository. Older UI builds only offered login. Use a new, separate dashboard volume for a new installation, not someone else's volume. |
| Setup says "already configured" | This instance already has a hash. Log in with its existing password. There is no second-user signup. |
| New password saved but login still fails on an older image | The old setup endpoint did not update the in-memory hash. Upgrade to this version; first-run setup now works without a restart. |
| Changed env password has no effect | A valid existing hash wins. `DASHBOARD_PASSWORD` seeds a fresh hash, it does not replace one. |
| Wrong password / 429 | Check the intended instance and password. Wait for the stated lockout instead of repeatedly retrying. |
| Dashboard loads but game does not | Read `entrypoint.log`, `download.log`, `dashboard.log` and game `latest.log`. Check actual launcher version, Java requirement and mod compatibility. Health is not a game test. |
| Missing or mismatched mod jar | The downloader stops before Minecraft launches. Check upstream availability and move out conflicting older jars; do not bypass checksum failures. |
| High CPU or loud fans | Check `docker stats`. Keep the two-CPU cap, inspect software rendering/disconnect screens and stop your own container when unused. |
| Container killed / game repeats every minute | Check Docker's OOM state and launcher logs. Heap size is not total memory. The launcher retries every 60 seconds after game exit. |
| Telemetry blank or old | A world and working MineScript telemetry job are required. The endpoint reports `stale` or `unavailable` with a reason instead of showing old readings. |
| Controls say success but nothing happens | Success means a command was queued. Check HeadlessMC specifics/mods, game state and game log; look is not implemented and mouse key names are unverified. |
| Login overlay missing after update | Hard reload the dashboard. The shell and auth-check are served without cache. |

Read local files without changing the game:

```sh
docker exec mc-headless tail -n 100 /data/logs/entrypoint.log
docker exec mc-headless tail -n 100 /data/logs/dashboard.log
docker exec mc-headless tail -n 100 /data/.minecraft/logs/latest.log
```

Some files do not exist until that component runs. Redact passwords, tokens, login codes, API keys and account identifiers before sharing logs.

## Updating and stopping

```sh
docker stop mc-headless
```

For an update, back up your volumes, rebuild the image, remove only the stopped container (without `-v`) and recreate it using the same named volumes and limits. Removing a container is not the same as deleting its data volumes. Never run a second client against an account that is already in use elsewhere.

## FAQ

**Can my friend set their own password on my dashboard?** No. This is one password per instance. They need their own installation for independent credentials. Only an unconfigured instance shows Create password.

**Is there a fee or paid API requirement?** No paid service is required by the dashboard. You supply the host and your own Minecraft entitlement; hosting and game-account costs are yours.

**Does it run without any rendering?** Not completely. Xvfb and software GL are used so texture loading works. No physical monitor is needed, but CPU rendering work remains.

**Does it prevent bans?** No. Server rules and enforcement still apply. Do not use automation where it is prohibited.

**Can I change versions with one env variable?** Not in the current source. See the version caveat before attempting a game launch.

**Can I test without joining a server?** Yes. Run the dashboard alone with Node 20+ and separate scratch directories. That tests HTTP/auth, not HeadlessMC:

```sh
npm ci --omit=dev
mkdir -p .local-test/home/logs .local-test/game .local-test/dashboard
HMC_HOME="$PWD/.local-test/home" MC_GDIR="$PWD/.local-test/game" \
  MC_LOGS="$PWD/.local-test/home/logs" DASH_DATA="$PWD/.local-test/dashboard" \
  PORT=3000 npm start
```

Node listens on all interfaces in this mode, so use a private test machine/firewall. Do not commit `.local-test`, cookie jars or credentials. No game process is launched by `npm start`.
