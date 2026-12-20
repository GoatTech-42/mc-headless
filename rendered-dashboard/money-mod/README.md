# DonutSMP balance reader

This Fabric client mod is independent of the bundled radar and inventory companion. It is pinned to Minecraft **1.21.11**, Fabric Loader **0.20.1** and Java **21**. Place `hmc-dashboard-donut-balance-1.0.0.jar` in the approved profile's game directory under `mods/`, with the client stopped. It does not need Fabric API, HMC-Specifics, the radar JAR, or a dashboard setting. No JAR is downloaded by the dashboard at runtime.

The reader checks the client's connected server address and scans the vanilla HUD’s active sidebar (including team-specific objectives and formatted score text) on the game thread every two seconds. Amounts are displayed at the precision provided by the sidebar. It emits only a validated amount, on change or with a slow local heartbeat. It sends no game commands and makes no external requests. The dashboard stores only a short history in memory for the current connection. Unknown layouts, competing amounts, other domains/ports and disconnected games fail closed. Like other Minecraft scoreboard data, the amount is informational, not an account statement.

## Rebuild and test

Use JDK 21 and the pinned Fabric Loader JAR from the existing installation. No network access is needed for compilation. The staged binary contains only this mod's classes, manifest and `fabric.mod.json`:

```sh
out=$(mktemp -d)
javac --release 21 -encoding UTF-8 -cp "$FABRIC_LOADER_JAR" -d "$out" money-mod/DonutBalance.java
jar --create --date=2026-01-01T00:00:00Z --file money-mod/hmc-dashboard-donut-balance-1.0.0.jar -C "$out" . -C money-mod fabric.mod.json
javac --release 21 -encoding UTF-8 -cp "$FABRIC_LOADER_JAR:$out" -d "$out" money-mod/BalanceFixture.java
java -cp "$FABRIC_LOADER_JAR:$out" local.hmc.money.BalanceFixture
```

The dashboard's separately staged optimization/defensive release pins for this exact Fabric profile are in `profile-mods.json`. Use the listed official URLs, verify SHA-512 against that manifest, and do not apply these binaries to incompatible Minecraft versions.
