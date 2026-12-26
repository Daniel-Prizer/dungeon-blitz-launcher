# Client compatibility

## Deployment status

On 3 December, the multiplayer origin served a 1,300,593-byte client, SHA-256 `81d00afaf757aeb6975826ecbc2f3971c54b07dd48ed36589848f2ee739f698a`. Patch 0.34.0 supports it, and later builds that leave the hooked code alone, with the feature contract below. The November 13 exact contract stays as a fallback for that build.

That afternoon Minesa deployed a 1,288,465-byte client (`swf-5296ccbe980a`, SHA-256 `2fe2279dd8fb5df46f4f589f926cc8a8fb82687de74628c7d7a70a9c6f5b96f1`). It changed two hooked bodies: `Game.method_1946` drops the bitmap lock/unlock around the parallax snapshot and draws it with `drawWithQuality`, and `SoundManager.method_103` no longer calls `GuildHall.NoteMusicChange`. Both were rebuilt with the same hooks and reviewed in raw p-code; no guard changed. Until 0.34.3 the display and audio-mix units were skipped on it (no widescreen in Original, High FPS refused). From 0.34.3 the recipe holds both variants, so both builds get all 19 units.

That evening Minesa deployed a 1,332,982-byte client (`swf-e0d76e1e68a0`, SHA-256 `4baaf1f997092d4296e15f6c1b2aefb728a5896e9fc10fb40b2a57d57ce1deef`) with a Sigil Store. Every hooked body matches a reviewed variant and no guard changed; `Game.method_1946` is back to the morning body. Its SymbolClass tag (`2bc1fea4…149da`) keeps `0=DungeonBlitz` and adds `8=a_SigilStorePageLeft` and `13=a_SigilStorePageRight`. These are two 460-byte vector sprites whose classes live in a new 6-body DoABC tag, used by the new `SigilStorePages` helper tag. That tag was reviewed and added to the recipe's bindings. Before 0.34.5 the whole-client bindings check refused this build, so all 19 units were skipped and High FPS was refused.

On 25 December both origins served a 1,401,137-byte client (`swf-dd03ecc28735`, SHA-256 `273c5f63dae4dac3859c6b662b3518e31114dcd8ad5956ac591561500167b7b4`), which 0.34.5 refused whole: its SymbolClass tag (`5cadb673…4cc8`) also binds `16=a_StatusIcon_Terrorize`, `19=a_StatusIcon_Electrocute`, `22=a_StatusIcon_HolyFire` and `25=a_StatusIcon_Hemorrhage`, four one-bitmap sprites with empty classes. No guard changed, and 13 hooked bodies did:

- `Main.method_561` reads its raster-scale ceiling from `loaderInfo.parameters.maxOverallScale`, falling back to the old 1.25. The launcher still keeps the computed scale, now by dropping the ceiling's final store.
- `SoundManager` was recompiled. Music plays at half volume, and a new Felbridge proximity mix runs at the end of the original tick, so the launcher's before/after-tick hooks cover it.
- `ActivePower.method_243` and `CombatState.method_884` return early for `BalanceHooks.HideEffect`; `ActivePower.method_872` changed around the unhooked effect code.
- `class_130.iinit`, `class_130.method_106`, `Room.method_1647` and `Room.method_562` differ only in constant-pool indices.

Patch 0.34.6 adds a reviewed variant of each. `scripts/RebaseBuilder.java` now also rebases the layout method and instance constructors. The three 3 December builds stay supported.

On 26 December both origins served a 1,465,995-byte client (`swf-60f7d89534ef`, SHA-256 `9767b31d80ff11af86f41654d134747c25068f6c0692078c93196ae6fee51fd9`). 0.35.0 kept 19 of its 20 units: `ChatBubble.method_328` now passes its text through `ChatChannels.BubbleText`, so only the chat-bubble sound level fell back. 0.36.0 adds the reviewed variant. No guard or SymbolClass tag changed. That day's `UI_4.swf` also adds five controls that no game code uses: `am_Fullscreen` and `am_FullscreenTip` in `a_HudTopRight`, and `am_QualityLeft`, `am_QualityText` and `am_QualityRight` in the `a_Menu` options window. In the unmodified game those buttons flash through their states and do nothing. `BlitzInput.HideUnusedButtons` (0.36.0 for the first, 0.36.1 for the Graphics Quality row) hides them until the game listens to them.

For 0.33.9, all 73 SWF assets were checked on both origins: 52 master-list assets and 21 level libraries. Four changed since 0.33.8: LevelsAC, LevelsLI07, LevelsNR and UI_4. Their original bytes are retained without launcher edits. Exact layouts and reusable recipes live in src/legacy. The local-client contract remains restricted to the selected loopback origin. Deployment evidence is not permission to accept future hashes. The retained-world GPU adapter is research only.

The current upstream door-trigger correction, graphics recovery catches, map recovery and unrelated game methods must remain intact. The launcher does not change dungeon rejoining, loot awards, simulation or server behavior.

## Network sends

The game flushes its socket after every packet. The Flash plugin starts only one queued write per frame once frames leave it no idle time, so a busy scene (each client reports the monsters it runs, about 95 on arrival in Wolf's End) built a queue in front of every later packet: movement, NPC and door requests left up to several seconds late, and other players saw the character where it had been. The archived server's movement budget would also reject part of a walk that arrives in one burst; the live server sent no such correction in any recorded run. Official AIR writes in the background and has no such queue.

The `network` unit replaces the flush in `Connection.SendPacket` with `BlitzNet.Sent`, which flushes once per rendered frame, and flushes before `Connection.method_205` closes a socket. Packet bytes and order are unchanged.

The clock is `ENTER_FRAME`, not `EXIT_FRAME`: every `gotoAndStop` dispatches `EXIT_FRAME` again, about 60 times while an area loads. 0.34.7 and 0.35.0 flushed on each of those, so the first packets after arriving still queued for about 60 frames (up to 4.6 s on a loaded PC).

Measured on the live game on 26 December, walking for 20 s right after arriving, with 25 ms of extra work per frame and a busy PC:

| Version                      | Report late, worst | Distance between the character and the position the server had, typical / worst |
| ---------------------------- | ------------------ | ------------------------------------------------------------------------------- |
| 0.34.6, one flush per packet | 15.4 s             | 657 / 1,344 px                                                                  |
| 0.35.0, `EXIT_FRAME`         | 2.5–4.6 s          | 46–56 / 660–1,278 px                                                            |
| 0.36.0, `ENTER_FRAME`        | 7 ms               | 39 / 87 px                                                                      |

Official AIR, measured without that load, is 25 / 67 px: the game reports a walk about four times a second.

`node scripts/test-send-latency.cjs` repeats both cases through the real host. Singleplayer uses its own exact contract and still sends per packet.

## Diagnose a change

1. Record the launcher version, symptom and relevant saved settings. Do not delete profiles or reinstall as a first diagnostic.
2. Fetch the public loading page and the SWF it actually references without authentication. Record the URL, clientrev, byte length and SHA-256. Use a disposable cache; query-string revisions alone are insufficient.
3. Check the fetched bytes against exact adapters and the complete reusable contract. A new hash can already be structurally compatible. A changed guarded method must fail until reviewed.
4. Inspect loaded UI/level assets too. Resolve level art through the loader's ApplicationDomain, as the native game does. Main-client compatibility does not prove unchanged artwork.
5. Compare the same revision with enhancements disabled. If original loading also fails, inspect page parsing, origin restrictions, asset requests and server reachability.

Unsupported adaptations retain the unmodified game and a compatibility note. They do not disable unrelated shell features. Saved preferences survive fallback.

## Feature contract (format 3)

Minesa ships client builds almost daily, and most change methods the launcher never touches. `runtime/game/resources/adaptive-contract-current.json` therefore pins features rather than whole clients. It has 20 independent units: `display` (canvas, widescreen, HUD and input helpers), `audio-mix` (tick and track hooks), one `audio:<method>` unit per sound-owner wrap, and `network` (one send per frame, see below). Each unit pins:

- every hooked method body byte-for-byte (`delta.inputHash`), plus at most eight reviewed variants;
- every constant-pool entry those bodies and their replacements reference, compared by content rather than index (`uses`);
- guard bodies whose behavior the helpers call into;
- the game traits (owner, name, kind, type or signature) that the helpers and inserted instructions resolve (`interface`).

Stage preamble, main ABC lead, root bindings, appended-pool content and the absence of game-supplied Blitz helpers stay whole-client checks. For bindings, every SymbolClass tag in the client must be in the recipe's reviewed list (sixteen at most, newest first). When a build binds new artwork, the builder stops and prints the tag's entries. If `0=DungeonBlitz` is unchanged and the other entries bind only new artwork, re-run with `--binding <sha256>`. If a unit's check fails, that unit is skipped and its methods stay original; the other units still apply. The runtime never scans or generates code. The adapter prefers any contract that applies completely, including the older exact recipes, before taking the most complete partial one.

When an update changes a hooked or guarded method:

1. Run `node scripts/prepare-feature-contract.cjs <client.swf> --base runtime/game/resources/adaptive-contract-current.json`. Unchanged bodies reuse their reviewed deltas. Changed hooked bodies are rebuilt offline by `scripts/RebaseBuilder.java` with the original anchors and hook counts; any other difference fails the build. The rebuilt variant goes first and the base recipe's earlier reviewed variants stay behind it (eight at most), so one recipe keeps serving both builds while Minesa rolls out or rolls back. Changed guards are reported and never approved automatically. Keep the previous recipe until the review is done; the generated recipe is gitignored and ships inside every packaged release (`resources/runtime/game/resources/`).
2. Review the reported bodies with raw p-code as described below, then re-run with the reviewed guard hashes.
3. After editing a helper (`src/legacy/Blitz*.as`), add `--helper <Name>` to recompile it with FFDec against the client and refresh the recipe's helper tags.
4. Run `node --test test/feature-contract.test.cjs` and the live checks in [TESTING](TESTING.md).

## Review and reconstruction

Use the pinned JPEXS tools to compare actual changed classes, raw ABC instructions, callers and exception tables. Decompilation alone can hide relevant instruction/handler differences. Preserve original inputs locally in ignored tooling.

The reusable contract verifies original constant-pool prefixes, complete semantic interfaces, root bindings, stage geometry, edited method envelopes and their dependencies. Existing deltas relocate only build-reviewed appended-symbol operands without changing encoded widths. Reparse the output and verify every retained/replaced body. Never approve an unfamiliar hash, reuse whole-file offsets or relax guards to force success.

Maintain independent multiplayer and singleplayer contracts. Local endpoint relocation runs only after the complete local presentation contract passes. Import bundled server code from the pinned Git object; do not copy accounts, saves, environment files or working changes from a server checkout.

The original reusable recipe derives from the reviewed October 11 source, SHA-256 `6ef9fcfc5514d5ffa9a5ef1fd008eaccbfcabf2051d2dd31a3a4629500837366`. Later complete recipes preserve upstream transition, interface, crop, canvas and map recovery changes. Their source/body/dependency hashes in metadata are authoritative.

## Presentation contracts

| Area              | Required invariant                                                                                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Camera            | Preserve floor rays, collision boundaries, smoothing and scripted/frozen paths. Centered follow changes only two reviewed horizontal clamp ranges; a missed side floor ray cannot beat a valid player-floor sample. |
| Transition/canvas | Preserve native allocation limits, catches and recovery. Keep the same frame through Login/None/Transfer, including a pending second Game.                                                                          |
| Map               | Raster, hit polygons and highlights use the authored 1152-pixel panel width. Redraw presentation without changing simulation clocks.                                                                                |
| Terrain           | Retain original tile sizes, budgets and clock behavior. Six even half-tile columns and the protected visible/prefetch ring prevent reuse gaps.                                                                      |
| Backdrops         | The class_82.method_193 hook bounds cache density while retaining 4,194,304-pixel/8191-side limits, inverse display size and allocation exceptions. Never invent replacement artwork.                               |
| HUD/menus         | Keep shared world roots fixed. Anchor individual screens, mixed utility children and full-view passive mattes. Preserve twip rounding, native vector corners and bitmap budgets.                                    |
| Input/audio       | Retain original keymaps, native handlers, fades, packets and gameplay methods. Helpers use only reviewed own-stage bindings and sound contexts.                                                                     |

## Verify and release

Follow [the test matrix](TESTING.md). Exercise real native artwork, input, camera, map, transitions, fullscreen, density changes and unknown-client fallback. Review owned screenshots; report account-free or inactive-desktop limits accurately.

For a release, synchronize versions, package in staging, retain production integrity fuses, sign and verify all physical files, then test the packaged updater and installer. [Development](DEVELOPMENT.md) describes publication. Keep the canonical old releases, the local version hold and update opt-out. Never interrupt a running game or install into an agent-owned copy.

Historical review notes remain in Git at the corresponding release tags.

## Earlier admission reviews

High FPS was removed in 0.35.0, so its admission rules no longer apply; [research/native-player](../research/native-player/README.md) keeps the reasons and measurements. The reviews below also cover the Flash adapter and stay as the record of what each client update changed.

The 0.31.2 compatibility update preserves Minesa's TouchBridge retention cleanup and new ScreenRepaint helper. That deployment prepends a three-instruction UI repaint call and adds its helper tag; the other 3,775 main method bodies and existing non-main tags are byte-identical to the preceding client. Review covered raw instructions, branches and both helper Error catches. The complete adapter retains the helper and its call. See the [deployment review](../research/native-player/deployments/2026-10-22.json).

The 0.31.1 resource fix includes the level libraries, which are absent from `masterFileList.xml`. Two current level files contain the same dialogue spelling correction; their other tags, constant pools, class contracts and all raw method bodies/exception tables are unchanged. [Level review](../research/native-player/level-resources.json) records the hashes and comparison. Unknown files and changed bytes still fail admission.

Source or helper changes need fresh native qualification. Failure restores Original and preserves preferences. No source guard was weakened for the configurable cap.

The pinned fork supports class-only placements, inherited symbols and non-mutating vector extraction. Offscreen bitmap draws retain the existing child-filter behavior; four synthetic filter probes differ from Flash, so full filter parity is not established. Mixing clips once after summing voices. Automatic timelines retain the effective 60/s ceiling while completed rendering uses its independent cap. Elapsed-time game methods, packet code, dungeon/session behavior and loot remain unchanged.

Refresh and Enter-to-revive add guards for the original selection, respawn and button-handler dependencies. Twelve native method envelopes and their exception tables remain byte-identical; [the control review](../research/native-player/session-controls.json) records their hashes. The helper calls the original handlers and preserves their authentication, enabled-state and cooldown checks. See [native qualification](../research/native-player/README.md).

The 0.32.1 audio correction gates the original fade loop at 60 Hz in the native player. Embedded Flash retains its existing callbacks. Its original loop instructions and exception data are retained; the other 3,775 game method bodies are unchanged from 0.32.0. Game cursor artwork now uses native `MouseCursorData` support without editing the client's cursor selection. [Audio and cursor review](../research/native-player/audio-cursor-review.json) records the comparison.

The 0.32.2 compatibility patch qualifies Minesa's AIR loading helper, Rankings navigation correction and BaseDamageMult fix. Raw instruction and exception review accounts for all four changed main bodies; the other 3,772 remain byte-identical. The existing adapter preserves all four changed bodies and every upstream helper. See [the October 23 review](../research/native-player/deployments/2026-10-23.json).

The 0.32.3 compatibility patch preserves Minesa's new map-mask drawing and non-interactive repaint cover. An exact map-refresh envelope variant retains the authored map width correction; older reviewed envelopes remain unchanged. Each method permits at most eight distinct, hash-checked replacements and rejects ambiguous or unfamiliar bytes. See [the October 24 review](../research/native-player/deployments/2026-10-24.json).

The 0.32.4 compatibility patch qualifies the October 25 guild raid, Neo quest, map teleport, loot-command and Sentinel changes. All nine changed main bodies and all 205 added helper bodies remain upstream code; the existing presentation recipe is unchanged. Raw branches and exception relocations were reviewed. See [the October 25 review](../research/native-player/deployments/2026-10-25.json).

The 0.33.0 update retains October 26 combat, loot-command and guild changes. A new exact `TakeDamage` envelope reapplies the three existing sound-owner wrappers while preserving the group-damage floater, branches and exception ranges. Other changed game methods and every upstream helper remain untouched. Autorun now permits the map without changing native movement handlers. Six earlier native admissions retain the same game code with only the updated launcher input helper. See [the October 26 review](../research/native-player/deployments/2026-10-26.json).

The 0.33.1 patch qualifies the October 27 combat, crafting and guild changes and October 28 enemy-armor adjustment. All changed game methods and both guild libraries remain byte-identical to upstream after adaptation. Refresh now uses an intercepted new-window request, preserving Flash's click gesture without navigating away or changing rendering detail. Eight earlier native admissions change only the launcher input helper. Native clocks and artwork pins are unchanged. See the [October 27](../research/native-player/deployments/2026-10-27.json) and [October 28](../research/native-player/deployments/2026-10-28.json) reviews.

The 0.33.3 patch supports the October 28 own-effects option and updated guild raid screens. A separate complete interface contract preserves the new checkbox, effect guards and closure. The existing sound-owner wrapper remains around its original call; previous contracts and singleplayer are unchanged. The UI_4 update adds the menu row without changing its ABC. See the [effects update review](../research/native-player/deployments/2026-10-28-effects.json).

The same patch also qualifies the later October 28 balance deployment. Its nine changed main methods and complete BalanceHooks tag remain upstream bytes; the effects contract needs no further change. See the [balance update review](../research/native-player/deployments/2026-10-28-balance.json).

The 0.33.4 patch qualifies the October 29 invitation persistence, guild-directory redraw, dead-player loot restriction and touch-chat updates. All five changed main bodies and all helper tags remain upstream bytes. The eight existing presentation recipes and native renderer are unchanged. See the [October 29 review](../research/native-player/deployments/2026-10-29.json).

The 0.33.5 patch qualifies the updated LevelsJC library. The Davan Longcut room now resumes from the server’s saved phase. Raw review accounts for two changed methods and three additions; the other 2,367 normalized methods and all artwork tags are unchanged. The complete upstream library is retained. Main-client hooks, native rendering and singleplayer remain unchanged. See the [October 30 review](../research/native-player/deployments/2026-10-30.json).

The 0.33.6 patch supports the November 2 client and six artwork updates. Its exact damage envelope retains the new incoming-damage hook and reapplies the three existing sound-owner wrappers. All other upstream methods and helper tags are preserved. The reviewed level libraries retain their server-authority phase snapshots and shared encounter randomness. Native rendering and the separate singleplayer contract are unchanged. See the [November 2 review](../research/native-player/deployments/2026-11-02.json).

The 0.33.7 patch supports the November 3 client. It preserves the combat floor-ray correction, disabled guild raid gate, explicit UI conversions and updated news-banner behavior. All 73 artwork files and existing presentation recipes are unchanged. The changed combat method and complete upstream helpers remain byte-identical after adaptation. See the [November 3 review](../research/native-player/deployments/2026-11-03.json).

The 0.33.8 patch supports the November 10 client. It preserves the upstream
DisciplinePassives.Damaged call, all three SoulthiefPassivePays conditions and
MapTeleport.Page selection. The existing three damage sound-owner wrappers and
1152-pixel map panel width are reapplied as separately pinned variants. The other
3,745 unhooked main bodies and all 54 upstream non-main tags remain byte-identical;
previous envelopes and the independent singleplayer contract remain supported.
Both official title clients passed anonymous native startup, completed-render
120-cap, resize and audio checks. See the [November 10 review](../research/native-player/deployments/2026-11-10.json).
