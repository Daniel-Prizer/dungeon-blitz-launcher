# Testing

## Automated checks

```powershell
npm run format:check
npm test
node scripts/test-modern-ui.cjs
```

Unit tests cover settings, input policy, links, adapters, scene/resource validation, updater safety and local-server lifecycle. UI tests cover draft/Save/Discard behavior, keyboard navigation and Settings at 800×600 and 1440×900.

Run from `D:/AI/projects/dungeon-blitz/storage/BlitzBrowser`. Launcher/singleplayer
artwork fixtures use the reviewed Git blobs from `D:/AI/projects/dungeon-blitz/source`
through `scripts/owned-source.cjs`; `BLITZ_SOURCE_ROOT` can select another checkout
containing the same pinned commit. They do not depend on sibling Downloads paths
or dirty working-tree assets. Source-resolution checks alone must not execute
the native test entry points, which also prepare runtimes or launch game hosts.

Native tests require the imported runtime and reviewed fixtures. Use the guarded inactive desktop, not the input desktop. Run camera, transition, native input/display, fullscreen and backdrop suites when those paths change. Inspect owned screenshots before claiming a visual pass. Test controls and counter-rate overrides must stay in disposable fixtures.

## Live account checks

`scripts/test-live.cjs` runs the dev launcher against the official server on the guarded inactive desktop and follows a JSON plan (`scripts/live-plans/`). Use only the dedicated test account; `BLITZ_LIVE_CREDENTIALS` points at its credentials file, which is never logged. `BLITZ_LIVE_PLAN` selects the plan and `BLITZ_PRIVATE_TIMEOUT_MS` extends the 240-second desktop limit. Captures and a log with the launcher state go to `.test-tools/live/<plan>/`. Game audio is muted (launcher volume 0) unless a plan sets `volume`, because tests share the PC's speakers.

- `original-world.json`: sign in (or reuse the saved session), enter the world with widescreen, Shift mount and auto-pet, then walk.

Measured on the development PC (3 December client): the game with hardware acceleration renders at 60 FPS after the DirectComposition fix (it ran at 3–4 FPS on the test desktop with DirectComposition enabled).

## Send latency

`node scripts/test-send-latency.cjs` runs the real Flash host on the inactive desktop against a local server. The fixture sends eight small packets in every 25 ms frame and, every 40th frame, 60 more between timeline moves that repeat `EXIT_FRAME` as a loading area does; first with one flush per packet and then through the shipped `BlitzNet` helper. It fails when batched packets are late (p90 over 100 ms), out of order, or when a packet written just before the connection closes is lost. No account or game server is involved.

## Independent fixtures

A production-named game executable can trigger a running farmer's process guard. While another game/agent is active, use genuine independently packaged fixtures rather than renaming a production EXE. Never restart or close someone else's session for a test.

- `test-owned-singleplayer-native.cjs --gpu --multiplayer`: anonymous native GPU startup and actual client/helper integration.
- `research-native-gpu-performance.cjs --60`: original-artwork/HUD fixture, source/native/render rates, GPU pixels, caps, resize and interrupted shutdown. The stage-rate flag is fixture-only.
- `test-compatible-native-suites.cjs <fixture.exe>`: existing camera/map and transition/terrain/menu suites through the independent shared host.
- `test-refresh-launcher.cjs <refresh-fixture.swf> <independent-host.exe>`: click the actual Flash refresh button, replace the game through the real launcher, select the same synthetic character and preserve fullscreen, resolution, zoom and saved settings. The isolated host must be `LocalWorldCompatibilityFixture.exe`; no production profile is used.
- `test-packaged-singleplayer.cjs`: actual packaged utility/server lifecycle, artwork, normal stop/restart and production archive-integrity positive/negative controls.
- `test-updater-electron.cjs --packaged --isolated-fixture`: packaged updater module, signatures, physical ASAR hashes, progress, tamper rejection, cleanup and rollback.
- `test-installer.cjs --isolated-fixture`: fresh/repeat install, registration, real shortcut files, busy-process refusal, path rejection, newer-build retention, old-build cleanup, signed rollback and managed uninstall.
- `test-previous-updater.cjs <signed-manifest> <retained-shim>`: complete new payload through an older signed native updater.

Run the updater fixture before the installer fixture. Test installations and their desktop helper use physical paths; native junction protection and Inno's redirection guard remain enabled. Test installers use a separate registration identity and shortcuts inside their own disposable folder.

For a new unsupported multiplayer source, add `--expect-native-fallback=<observed-sha256>` to the native GPU title check. It asserts source rejection and working Original integration; it does not approve that hash for GPU adaptation.

Camera/map, transition/terrain, native window bridge, production archive integrity, singleplayer, signed updating and independent installer remain release gates. Refresh/revive dependency review covers raw ABC instructions and exception tables, preserving all twelve original method envelopes. Minesa's TouchBridge cleanup and ScreenRepaint remain intact.

## Limits

Cursor tests use dry-run application and never call ClipCursor or alter shared input. Audio fixtures mute only their own process-tree session on an inactive desktop. No endpoint volume changes, accounts or live games are used. These tests do not establish authenticated combat performance, all dungeon effects, listening quality, Explorer behavior or physical monitor scanout. The retired worker's historical 426 figure counted world rendering only and is not a whole-game FPS result.
