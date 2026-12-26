# Client features

## Display

The game runs in Flash. Game scale ranges from 50% to 300%; scales above Fit crop the picture. Rendering resolution is independent: 100%, 75% or 50%, with lower values trading sharpness for fewer raster pixels. Normal 1080p/1440p views use native bitmap sizing with Windows DPI compensation. Large surfaces retain the existing raster budget.

Widescreen extends the horizontal world view using original artwork. Centered camera changes only the reviewed horizontal follow clamps; room rays, vertical floors and native smoothing remain. Centered hotbar restores the original HUD arrangement inside the wide world. See [widescreen internals](WIDESCREEN.md).

The tutorial keeps its authored 3:2 viewport so scripted targets and backgrounds align. Widescreen resumes after leaving the tutorial.

F11 toggles fullscreen. Escape stays with game menus; in Settings it dismisses the dialog or cancels key capture. Ctrl+, opens Settings. Closing, changing characters and reconnecting have no leave-game confirmation.

## Controls

- Autorun defaults to typed Ö and can be rebound to a validated physical key. It holds the direction selected when activated, including while the map is open or the game is tabbed out. Toggle, manual movement, typing, the forge, Settings, hide and disabling stop it. It never sends input to another application.
- Optional Left Shift mounting forwards the current native mount binding. Original Shift typing, right Shift and existing bindings remain. Game/server restrictions still apply.
- Cursor lock is opt-in and uses its saved shortcut. Settings, blur, hiding and close release it. Escape and F11 remain reserved; Alt+Tab and Alt+F4 retain their Windows behavior.
- Crosshairs are optional game-window cursors. Original recoloring preserves cursor geometry and alpha; system cursors are not changed.
- Enter activates the existing revive button when it is available. Chat, native cooldowns and held-key suppression still apply.
- Optional auto-deploy pet presses the player's own pet key when no pet is out and the summon is off cooldown. It waits while typing, rebinding keys, in the forge, dead, using a power or in a cutscene, and backs off (3 s doubling to 60 s) when the game declines the summon, for example in towns. Game and server rules still apply.
- The top-right refresh arrow restarts the current game and requests the same character through its normal Play handler, retaining fullscreen, zoom and rendering resolution. Resume expires after 60 seconds and cancels on manual input, a different account or a missing character. It requires the game's normal remembered session; no credentials are captured.

## Audio and links

Master volume affects only the game process tree. Reviewed audio adapters add music, effects, UI and ambience levels without replacing the original fade logic. Unsupported clients retain master volume but disable category controls.

Rankings and approved external game links open in the default browser. Genuine game reload links retain their native behavior.

## Settings and compatibility

Settings edits are local drafts until Save. Discard, Close, Back and Escape do not apply them. Crosshair, display and sound settings apply without restarting and are restored when the game replaces its session. Saving a new server address does not reconnect. The explicit Reconnect action applies server changes; acceleration requires restart.

Display, input and category-audio helpers depend on reviewed client contracts. The feature contract applies each unit independently: an update that changes one hooked method restores only that feature's original code. Window controls, settings and signed updating remain independent. See [compatibility review](MINESA-UPDATES.md) and [test coverage](TESTING.md).
