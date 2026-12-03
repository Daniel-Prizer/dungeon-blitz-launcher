'use strict';
const {
  app,
  BrowserWindow,
  ipcMain,
  protocol,
  session,
  Menu,
  screen,
  powerSaveBlocker,
  nativeTheme,
  shell,
} = require('electron');
// Setup invokes this local, windowless mode directly. It never creates the
// game/UI, reads player settings or acquires the normal launcher's profile lock.
if (process.argv.includes('--setup-update')) {
  void require('./setup-update.cjs').run(app);
  return;
}
const fs = require('node:fs'),
  path = require('node:path');
const { gameURL, validSettings, AUDIO_BUSES } = require('./policy.cjs');
const { valid: validCrosshair } = require('./crosshair.js');
const { valid: validAutorunKey } = require('./autorun-binding.js');
const { loadStore } = require('./store.cjs');
const { LegacyRuntime } = require('./legacy-runtime.cjs');
const { modernAddress } = require('./game-source.cjs');
const { NativePlayerRuntime } = require('./native-player-runtime.cjs');
const { Updater } = require('./updater.cjs');
const { Singleplayer } = require('./singleplayer.cjs');
const { classifyLink } = require('./legacy/links.cjs');
const smoke = !app.isPackaged && process.argv.includes('--smoke-test');
const privateDesktop = smoke && process.argv.includes('--private-desktop');
if (privateDesktop)
  require('node:child_process').execFileSync(
    path.join(__dirname, '../.test-tools/PrivateDesktop.exe'),
    ['--check'],
    { windowsHide: true }
  );
// Keep the existing local settings and sign-in profile through the product rename.
app.setPath(
  'userData',
  smoke
    ? path.join(__dirname, '../.test-profile')
    : path.join(app.getPath('appData'), 'Blitz Browser')
);
app.setName('Dungeon Blitz Launcher');
const store = loadStore(app.getPath('userData'));
if (!store.data.settings.hardwareAcceleration) app.disableHardwareAcceleration();
app.enableSandbox();
protocol.registerSchemesAsPrivileged([
  { scheme: 'blitz', privileges: { standard: true, secure: true } },
]);
const UI = 'blitz://app/index.html';
const TITLEBAR_HEIGHT = 32;
let win,
  game,
  updater,
  gameAddress = '',
  modal = null,
  error = '',
  loading = true,
  closing = false,
  blocker = null,
  fullscreenRevision = 0,
  capturingShortcut = false;
let singleplayer,
  launchRevision = 0,
  activeSettings = null;
let nativePreparation = null,
  nativeFallback = '';
const externalLinks = [];
let lastExternalLink = 0;
async function openGameLink(event) {
  const link = classifyLink(event.url, gameAddress);
  if (
    !link ||
    link.type !== 'external' ||
    event.userGesture !== true ||
    modal ||
    Date.now() - lastExternalLink < 1000
  )
    return;
  lastExternalLink = Date.now();
  // Record browser handoffs in tests without launching an external application.
  if (smoke) {
    externalLinks.push(link.url);
    return;
  }
  try {
    await shell.openExternal(link.url);
  } catch (_) {
    if (win && !win.isDestroyed() && !closing) {
      error = 'The link could not open in your default browser.';
      modal = 'error';
      layout();
      win.webContents.focus();
    }
  }
}
function state() {
  return {
    settings: store.data.settings,
    gameURL: gameAddress,
    loading,
    error,
    modal,
    fullscreen: win?.isFullScreen() || false,
    cursor: game?.cursorState || { enabled: store.data.settings.cursorLock, active: false },
    audio: game?.audioState || null,
    gpu: game?.gpuStatus || null,
    native:
      game?.nativeStatus || (nativeFallback ? { phase: 'fallback', reason: nativeFallback } : null),
    singleplayer: singleplayer?.status || { phase: 'stopped' },
    activeSingleplayer: activeSettings?.ownedSingleplayer === true,
    originalPointer: game?.originalPointer || null,
    audioIntegration: game?.audioIntegration ?? null,
    clientIntegration: game?.clientIntegration ?? null,
    capturingShortcut,
    version: app.getVersion(),
    update: updater?.status || { phase: 'development' },
    pendingURL:
      !!activeSettings &&
      (activeSettings.ownedSingleplayer !== store.data.settings.ownedSingleplayer ||
        activeSettings.gameURL !== store.data.settings.gameURL ||
        activeSettings.gameRenderer !== store.data.settings.gameRenderer),
  };
}
function publish() {
  if (win && !win.isDestroyed()) win.webContents.send('blitz:state', state());
}
function layout() {
  if (!win || win.isDestroyed()) return;
  const [width, height] = win.getContentSize(),
    top = win.isFullScreen() ? 0 : TITLEBAR_HEIGHT;
  game?.resize(
    { x: 0, y: top, width, height: Math.max(1, height - top) },
    win.isVisible() && !win.isMinimized() && !modal,
    win.isFullScreen()
  );
  const awake = !!game && store.data.settings.keepGameAwake;
  if (awake && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension');
  if (!awake && blocker !== null) {
    powerSaveBlocker.stop(blocker);
    blocker = null;
  }
  publish();
}
function focusGame() {
  if (!modal) game?.focus();
}
function openSettings() {
  capturingShortcut = false;
  modal = 'settings';
  layout();
  if (!smoke || privateDesktop) win.focus();
  win.webContents.focus();
}
function finishFullscreen(revision, requested) {
  if (
    !win ||
    win.isDestroyed() ||
    revision !== fullscreenRevision ||
    win.isFullScreen() !== requested ||
    modal
  )
    return;
  layout();
  focusGame();
}
function setFullscreen(value) {
  capturingShortcut = false;
  const revision = ++fullscreenRevision,
    requested = !!value;
  modal = null;
  if (!smoke || privateDesktop) win.focus();
  win.setFullScreen(requested);
  layout();
  setImmediate(() => finishFullscreen(revision, requested));
}
function keyboard(event, input) {
  if (modal === 'settings' && capturingShortcut) return;
  if (input.type !== 'keyDown') return;
  const key = input.key.toLowerCase(),
    ctrl = input.control || input.meta;
  if (key === 'f11') setFullscreen(!win.isFullScreen());
  else if (key === 'escape' && modal) {
    modal = null;
    layout();
    focusGame();
  } else if (ctrl && key === ',') openSettings();
  else return;
  event.preventDefault();
}
async function startGame(settingsOverride = null, resume = null) {
  const revision = ++launchRevision,
    settings = { ...(settingsOverride || store.data.settings) };
  capturingShortcut = false;
  nativePreparation?.abort();
  nativeFallback = '';
  game?.close();
  game = null;
  error = '';
  loading = true;
  activeSettings = settings;
  layout();
  try {
    const root = app.isPackaged
      ? path.join(process.resourcesPath, 'runtime')
      : path.join(__dirname, '../runtime');
    const local = settings.ownedSingleplayer
      ? await singleplayer.start()
      : (await singleplayer.stop(), null);
    if (closing || revision !== launchRevision) return;
    gameAddress = local?.url || settings.gameURL;
    // The game's own options (sound/music volume, mute, toggles) follow the
    // player between Original and High FPS; sign-in data stays separate.
    if (!local)
      require('./game-options-sync.cjs').syncGameOptions(
        path.join(app.getPath('appData'), smoke ? 'BlitzBrowser-Game-Test' : 'BlitzBrowser-Game'),
        path.join(app.getPath('userData'), 'native-player'),
        gameAddress
      );
    // Preserve the saved GPU choice when switching to the separately reviewed
    // local Flash client. Local GPU artwork has not been reviewed for parity.
    let Runtime = LegacyRuntime;
    let prepared = null;
    if (settings.gameRenderer === 'native' && !local) {
      if (settings.hardwareAcceleration === false)
        nativeFallback =
          'Enable graphics acceleration and restart to use High FPS. Original rendering is active.';
      else {
        const controller = new AbortController();
        nativePreparation = controller;
        try {
          prepared = await NativePlayerRuntime.prepare(
            root,
            gameAddress,
            path.join(app.getPath('userData'), 'native-player'),
            controller.signal
          );
          prepared.frameCap = settings.nativeFrameCap;
          Runtime = NativePlayerRuntime;
        } catch (e) {
          // A newer launch aborted this preparation; its status is not ours.
          if (revision === launchRevision) nativeFallback = e.message;
        }
        if (nativePreparation === controller) nativePreparation = null;
        if (closing || revision !== launchRevision) {
          prepared?.close();
          return;
        }
      }
    }
    let instance;
    try {
      instance = new Runtime(
        root,
        win.getNativeWindowHandle(),
        smoke,
        privateDesktop,
        gameAddress,
        settings.hardwareAcceleration,
        prepared || { singleplayerPorts: local?.ports }
      );
    } catch (e) {
      prepared?.close();
      throw e;
    }
    game = instance;
    const current = () => game === instance && !closing;
    instance.on('ready', () => {
      if (!current()) return;
      instance.configure(store.data.settings);
      if (resume && require('./legacy/refresh.cjs').valid(resume)) {
        instance.send({ type: 'resume-character', value: resume });
        resume = null;
      }
      layout();
      if (win.isFocused()) focusGame();
    });
    instance.on('failure', (message) => {
      if (!current()) return;
      error = String(message).slice(0, 300);
      loading = false;
      modal = 'error';
      layout();
      win.webContents.focus();
    });
    instance.on('status', () => {
      if (current()) publish();
    });
    instance.on('cursor-setting', (enabled) => {
      if (!current()) return;
      // A foreground shortcut uses the same validated, atomically saved setting
      // as the local checkbox. Native confinement releases immediately first.
      void action('save-settings', { cursorLock: enabled }).catch(() => {
        if (current()) {
          instance.configure(store.data.settings);
          publish();
        }
      });
    });
    instance.on('event', (event) => {
      if (!current()) return;
      if (event.type === 'original-pointer')
        try {
          const p = event.value;
          if (p === null) {
            instance.originalPointer = null;
            publish();
          } else if (
            Number.isInteger(p?.width) &&
            p.width >= 9 &&
            p.width <= 145 &&
            typeof p.compressed === 'string' &&
            p.compressed.length < 27000
          ) {
            const rgba = require('zlib').inflateSync(Buffer.from(p.compressed, 'base64'), {
              maxOutputLength: 145 * 145 * 4,
            });
            if (rgba.length === p.width * p.width * 4) {
              instance.originalPointer = {
                width: p.width,
                hotspotX: p.hotspotX,
                hotspotY: p.hotspotY,
                rgba: rgba.toString('base64'),
              };
              publish();
            }
          }
        } catch {}
      if (event.type === 'loading') loading = !!event.value;
      if (
        (event.type === 'client-integration' || event.type === 'audio-integration') &&
        event.value === false
      )
        updater?.checkForClientUpdate?.();
      if (event.type === 'zoom-applied') layout();
      if (event.type === 'error') {
        error = String(event.message).slice(0, 300);
        modal = 'error';
        layout();
        win.webContents.focus();
      }
      if (event.type === 'fullscreen')
        setFullscreen(typeof event.value === 'boolean' ? event.value : !win.isFullScreen());
      if (event.type === 'settings') openSettings();
      if (event.type === 'close-window' || event.type === 'close') win.close();
      publish();
      if (event.type === 'external-link') {
        const refresh = require('./legacy/refresh.cjs').fromLink(event.url, gameAddress);
        if (refresh && event.userGesture === true && !modal && !loading) {
          void startGame(activeSettings, refresh);
          return;
        }
        if (
          instance.nativePlayer &&
          event.userGesture === true &&
          !modal &&
          classifyLink(event.url, gameAddress)?.type === 'reload'
        )
          void startGame(activeSettings);
        else void openGameLink(event);
      }
      if (
        event.type === 'refresh-character' &&
        !modal &&
        !loading &&
        require('./legacy/refresh.cjs').valid(event.value)
      )
        void startGame(activeSettings, event.value);
    });
    instance.on('key', (key) => {
      if (!current()) return;
      if (key === 'settings') openSettings();
      else if (key === 'fullscreen') setFullscreen(!win.isFullScreen());
    });
    layout();
  } catch (e) {
    if (closing || revision !== launchRevision) return;
    error = e.message;
    loading = false;
    modal = 'error';
    layout();
  }
}
async function action(name, value) {
  switch (name) {
    case 'state':
      return state();
    case 'settings':
      openSettings();
      break;
    case 'dismiss':
      capturingShortcut = false;
      modal = null;
      layout();
      focusGame();
      break;
    case 'capture-shortcut':
      capturingShortcut = modal === 'settings' && value === true;
      publish();
      break;
    case 'fullscreen':
      setFullscreen(!win.isFullScreen());
      break;
    case 'exit-fullscreen':
      setFullscreen(false);
      break;
    case 'restart-game':
      modal = null;
      startGame();
      break;
    case 'change-character':
      // Reload the active origin through the game host. The original game's
      // saved account session survives; a pending server URL is not applied.
      if (game && !loading) {
        capturingShortcut = false;
        modal = null;
        error = '';
        loading = true;
        if (game.nativePlayer) {
          void startGame(activeSettings);
          return;
        }
        game.send({ type: 'reload' });
        layout();
        focusGame();
      }
      break;
    case 'toggle-cursor':
      return action('save-settings', { cursorLock: !store.data.settings.cursorLock });
    case 'check-updates':
      if (updater) void updater.check();
      break;
    case 'install-update':
      if (updater?.installAfterExit(true)) {
        updater.installAfterExit = () => false;
        win.close();
      }
      break;
    case 'restore-previous':
      await require('./rollback.cjs').restorePrevious({
        updater,
        snapshot: () => {
          const backups = path.join(app.getPath('userData'), 'rollback-preferences');
          fs.mkdirSync(backups, { recursive: true });
          fs.writeFileSync(
            path.join(backups, app.getVersion() + '-' + Date.now() + '.json'),
            JSON.stringify(store.data, null, 2),
            { flag: 'wx' }
          );
        },
        disableUpdates: () => action('save-settings', { autoUpdates: false }),
        close: () => win.close(),
      });
      break;
    case 'save-settings': {
      if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('Invalid settings.');
      if ('gameURL' in value && !gameURL(value.gameURL))
        throw new Error(
          'Use an HTTPS game URL, or HTTP for localhost. Passwords in URLs are not allowed.'
        );
      if (
        'volume' in value &&
        (!Number.isInteger(value.volume) || value.volume < 0 || value.volume > 100)
      )
        throw new Error('Volume must be a whole number from 0 to 100.');
      if ('renderResolution' in value && ![0.5, 0.75, 1].includes(value.renderResolution))
        throw new Error('Choose 100%, 75% or 50% rendering resolution.');
      if ('gameRenderer' in value && !['original', 'native'].includes(value.gameRenderer))
        throw new Error('Choose Original or High FPS.');
      if (
        'nativeFrameCap' in value &&
        (!Number.isInteger(value.nativeFrameCap) ||
          value.nativeFrameCap < 30 ||
          value.nativeFrameCap > 1000)
      )
        throw new Error('Frame cap must be a whole number from 30 to 1000.');
      if ('ownedSingleplayer' in value && typeof value.ownedSingleplayer !== 'boolean')
        throw new Error('Choose a valid singleplayer mode.');
      if (
        'gpuFrameCap' in value &&
        (!Number.isInteger(value.gpuFrameCap) || value.gpuFrameCap < 15 || value.gpuFrameCap > 1000)
      )
        throw new Error('GPU frame cap must be a whole number from 15 to 1000.');
      if (
        !(value.ownedSingleplayer ?? store.data.settings.ownedSingleplayer) &&
        ['gpu', 'native'].includes(value.gameRenderer ?? store.data.settings.gameRenderer) &&
        !modernAddress(value.gameURL ?? store.data.settings.gameURL)
      )
        throw new Error('Choose Original rendering for a local or custom server.');
      if ('showFPS' in value && typeof value.showFPS !== 'boolean')
        throw new Error('Show FPS counter must be on or off.');
      if ('experimentalWidescreen' in value && typeof value.experimentalWidescreen !== 'boolean')
        throw new Error('Experimental 16:9 must be on or off.');
      if ('centeredHotbar' in value && typeof value.centeredHotbar !== 'boolean')
        throw new Error('Original centered hotbar must be on or off.');
      if ('centeredCamera' in value && typeof value.centeredCamera !== 'boolean')
        throw new Error('Centered camera must be on or off.');
      if ('autoUpdates' in value && typeof value.autoUpdates !== 'boolean')
        throw new Error('Automatic updates must be on or off.');
      if ('shiftMount' in value && typeof value.shiftMount !== 'boolean')
        throw new Error('Left Shift mount shortcut must be on or off.');
      if ('autoPet' in value && typeof value.autoPet !== 'boolean')
        throw new Error('Pet auto-deploy must be on or off.');
      if ('autorun' in value && typeof value.autorun !== 'boolean')
        throw new Error('Autorun must be on or off.');
      if ('autorunKey' in value && !validAutorunKey(value.autorunKey))
        throw new Error('Choose one autorun key. Modifiers, F11 and Escape are reserved.');
      if (
        (value.autorun ?? store.data.settings.autorun) &&
        (value.autorunKey ?? store.data.settings.autorunKey) ===
          (value.unlockKey ?? store.data.settings.unlockKey)
      )
        throw new Error('Choose different keys for autorun and cursor lock.');
      if (
        (value.shiftMount ?? store.data.settings.shiftMount) &&
        (value.unlockKey ?? store.data.settings.unlockKey) === 'ShiftLeft'
      )
        throw new Error(
          'Choose a different cursor-lock shortcut before using Left Shift for your mount.'
        );
      if (
        'audioMix' in value &&
        (!value.audioMix ||
          Array.isArray(value.audioMix) ||
          !AUDIO_BUSES.every(
            (key) =>
              Number.isInteger(value.audioMix[key]) &&
              value.audioMix[key] >= 0 &&
              value.audioMix[key] <= 100
          ))
      )
        throw new Error('Sound volumes must be whole numbers from 0 to 100.');
      if (
        'crosshair' in value &&
        (!value.crosshair ||
          typeof value.crosshair !== 'object' ||
          Array.isArray(value.crosshair) ||
          Object.keys(value.crosshair).length !== 4 ||
          !Object.entries(validCrosshair(value.crosshair)).every(
            ([key, v]) => value.crosshair[key] === v
          ))
      )
        throw new Error('Choose a valid crosshair style, color and size.');
      const previous = store.data.settings,
        next = validSettings({ ...previous, ...value });
      store.data.settings = next;
      try {
        store.save();
      } catch {
        store.data.settings = previous;
        throw new Error('Settings could not be saved. Check free disk space.');
      }
      game?.configure(next);
      layout();
      if (updater && previous.autoUpdates !== next.autoUpdates) {
        updater.stop();
        updater.enabled = next.autoUpdates;
        updater.start();
        if (game?.clientIntegration === false || game?.audioIntegration === false)
          updater.checkForClientUpdate?.();
      }
      return {
        ok: true,
        message:
          previous.gameRenderer !== next.gameRenderer
            ? 'Saved. Reconnect game to change the renderer.'
            : previous.hardwareAcceleration !== next.hardwareAcceleration
              ? 'Saved. Restart the launcher to change graphics acceleration.'
              : 'Saved',
      };
    }
    default:
      throw new Error('Unsupported launcher action.');
  }
  return { ok: true };
}
async function start() {
  const runtimeRoot = app.isPackaged
    ? path.join(process.resourcesPath, 'runtime')
    : path.join(__dirname, '../runtime');
  const localArchive = path.join(runtimeRoot, 'singleplayer.asar');
  singleplayer = new Singleplayer({
    bundle: fs.existsSync(localArchive) ? localArchive : path.join(runtimeRoot, 'singleplayer'),
    dataDir: path.join(app.getPath('userData'), 'singleplayer'),
    fork: (entry, args, options) => require('electron').utilityProcess.fork(entry, args, options),
  });
  singleplayer.on('status', () => {
    if (!closing && activeSettings?.ownedSingleplayer && singleplayer.status.phase === 'error') {
      error = singleplayer.status.error;
      loading = false;
      modal = 'error';
      layout();
    } else publish();
  });
  if (app.isPackaged) {
    const installRoot = require('./update-policy.cjs').installationRoot(
      process.execPath,
      app.getVersion()
    );
    if (installRoot) {
      updater = new Updater({
        current: app.getVersion(),
        cache: path.join(app.getPath('userData'), 'updates'),
        installRoot,
        helper: path.join(process.resourcesPath, 'runtime/UpdateInstaller.exe'),
        enabled: store.data.settings.autoUpdates,
        waitPids: () => [game?.child?.pid, game?.host?.pid, singleplayer?.child?.pid],
      });
      updater.on('state', publish);
      updater.start();
    } else
      updater = {
        status: {
          phase: 'unavailable',
          error:
            'Install the launcher using Setup, or extract the complete portable ZIP, to enable automatic updates.',
        },
        stop: () => {},
        start: () => {},
        check: () => {},
        installAfterExit: () => false,
      };
  }
  nativeTheme.themeSource = 'dark';
  const ses = session.defaultSession;
  ses.protocol.handle('blitz', (request) => {
    const u = new URL(request.url),
      name = u.pathname.slice(1);
    if (
      u.hostname !== 'app' ||
      ![
        'index.html',
        'ui.js',
        'ui.css',
        'shortcuts.js',
        'autorun-binding.js',
        'crosshair.js',
        'icon.png',
        'wordmark.png',
        'titlebar-stone.svg',
        'settings-frame.svg',
        'settings-inset.svg',
        'nunito.ttf',
      ].includes(name)
    )
      return new Response('Not found', { status: 404 });
    const file = /\.(png|svg|ttf)$/.test(name)
      ? path.join(__dirname, '../assets', name)
      : path.join(__dirname, name);
    return new Response(fs.readFileSync(file), {
      headers: {
        'Content-Type': name.endsWith('.js')
          ? 'text/javascript'
          : name.endsWith('.css')
            ? 'text/css'
            : name.endsWith('.png')
              ? 'image/png'
              : name.endsWith('.svg')
                ? 'image/svg+xml'
                : name.endsWith('.ttf')
                  ? 'font/ttf'
                  : 'text/html',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });
  ses.setPermissionRequestHandler((_wc, _p, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.on('will-download', (event) => event.preventDefault());
  ses.webRequest.onBeforeRequest((details, callback) =>
    callback({ cancel: !details.url.startsWith('blitz://app/') })
  );
  const saved = store.data.window,
    display = screen.getPrimaryDisplay().workArea;
  win = new BrowserWindow({
    width: Math.max(800, Math.min(saved.width || 1280, display.width)),
    height: Math.max(600, Math.min(saved.height || 900, display.height)),
    minWidth: 800,
    minHeight: 600,
    show: !smoke,
    title: 'Dungeon Blitz Launcher',
    backgroundColor: '#484955',
    icon: path.join(__dirname, '../assets/icon.ico'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#e3dba6', height: TITLEBAR_HEIGHT },
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });
  Menu.setApplicationMenu(null);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
  win.webContents.on('before-input-event', keyboard);
  ipcMain.handle('blitz:action', async (event, name, value) => {
    if (
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== UI
    )
      throw new Error('Untrusted command source.');
    try {
      return await action(name, value);
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  await win.loadURL(UI);
  startGame();
  if (saved.maximized && !smoke) win.maximize();
  for (const event of [
    'resize',
    'move',
    'show',
    'hide',
    'minimize',
    'maximize',
    'unmaximize',
    'restore',
    'enter-full-screen',
    'leave-full-screen',
  ])
    win.on(event, layout);
  for (const event of ['enter-full-screen', 'leave-full-screen'])
    win.on(event, () => {
      const revision = fullscreenRevision;
      setImmediate(() => finishFullscreen(revision, win?.isFullScreen()));
    });
  win.on('close', async (event) => {
    event.preventDefault();
    if (closing) return;
    closing = true;
    nativePreparation?.abort();
    ++launchRevision;
    store.data.window = {
      width: win.getNormalBounds().width,
      height: win.getNormalBounds().height,
      maximized: win.isMaximized(),
    };
    try {
      store.save();
    } catch {}
    updater?.stop();
    game?.close();
    win.hide();
    await singleplayer.stop();
    if (store.data.settings.autoUpdates) updater?.installAfterExit(false);
    win.destroy();
    app.quit();
  });
  win.on('closed', () => {
    win = null;
  });
  publish();
  if (smoke)
    global.__blitzTest = {
      state,
      externalLinks,
      nativeCommand: (_id, command) => game?.send(command),
      runtime: () => game,
      shutdown: async () => {
        closing = true;
        game?.close();
        await singleplayer.stop();
        win.destroy();
        app.quit();
      },
    };
}
if (!smoke && !app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      focusGame();
    }
  });
  app
    .whenReady()
    .then(start)
    .catch((e) => {
      console.error('Launcher startup failed:', e.message);
      app.quit();
    });
}
let quitDrain;
app.on('before-quit', (event) => {
  game?.close();
  if (singleplayer?.child) {
    event.preventDefault();
    if (!quitDrain) {
      closing = true;
      ++launchRevision;
      updater?.stop();
      win?.hide();
      quitDrain = singleplayer.stop().then(() => app.quit());
    }
  }
});
app.on('window-all-closed', () => app.quit());
