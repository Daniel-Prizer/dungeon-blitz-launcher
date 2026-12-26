'use strict';
// Live account check on the guarded inactive desktop. Runs the dev launcher against
// the official server and executes a JSON plan of steps (wait, capture, click, type,
// key, hold, states). Only the dedicated test account may be used; its credentials
// are read from BLITZ_LIVE_CREDENTIALS ({"login","password"}) and sent as key input
// only, never logged or written.
//   set BLITZ_LIVE_PLAN=<absolute path>\scripts\live-plans\original-world.json
//   set BLITZ_PRIVATE_TIMEOUT_MS=180000
//   .test-tools\PrivateDesktop.exe <node.exe> <absolute path>\scripts\test-live.cjs
// Results go to .test-tools/live/<name>/.
const fs = require('node:fs'),
  path = require('node:path');
const root = path.resolve(__dirname, '..');
const desktop = process.env.BLITZ_PRIVATE_DESKTOP;
if (!desktop || !desktop.startsWith('BlitzTest-'))
  throw Error('Run inside .test-tools/PrivateDesktop.exe; never on the input desktop.');
const plan = JSON.parse(fs.readFileSync(process.env.BLITZ_LIVE_PLAN, 'utf8'));
const out = path.join(root, '.test-tools/live', String(plan.name || 'run').replace(/[^\w-]/g, ''));
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const logFile = path.join(out, 'log.txt');
const log = (...a) =>
  fs.appendFileSync(logFile, new Date().toISOString() + ' ' + a.join(' ') + '\n');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const secrets = () => {
  const file = process.env.BLITZ_LIVE_CREDENTIALS;
  if (!file) throw Error('Set BLITZ_LIVE_CREDENTIALS to the test account file.');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
};

(async () => {
  const { _electron: electron } = require(path.join(root, 'node_modules/playwright'));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (plan.accel) env.BLITZ_TEST_ACCELERATION = '1';
  const app = await electron.launch({
    executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [root, '--smoke-test', '--private-desktop'],
    env,
    cwd: root,
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => window.blitz);
  const call = (name, value) => page.evaluate(([n, v]) => window.blitz.action(n, v), [name, value]);
  const cmd = (value) => app.evaluate(({}, v) => global.__blitzTest.nativeCommand(null, v), value);
  await app.evaluate(
    ({ BrowserWindow }, s) => {
      const w = BrowserWindow.getAllWindows()[0];
      w.setContentSize(s[0], s[1]);
      w.showInactive();
    },
    plan.size || [2560, 1392]
  );
  await call('save-settings', {
    gameURL: 'https://dungeonblitzr.theminesa.studio/',
    gameZoom: 1,
    renderResolution: 1,
    showFPS: false,
    cursorLock: false,
    autoUpdates: false,
    // Silent unless a plan asks for sound: tests share the PC's speakers.
    volume: 0,
    ...(plan.settings || {}),
  });
  await call('restart-game');
  log('started', JSON.stringify(plan.settings || {}));

  const input = (i) => cmd({ type: 'test-input', input: i });
  const key = async (k) => {
    await input({ type: 'keyDown', keyCode: k });
    await wait(40);
    await input({ type: 'keyUp', keyCode: k });
  };
  const typeText = async (text) => {
    for (const ch of text) {
      await input({ type: 'char', keyCode: ch });
      await wait(25);
    }
  };
  const click = async ([x, y]) => {
    await input({ type: 'mouseMove', x, y });
    await wait(30);
    await input({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    await wait(60);
    await input({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  };
  let shot = 0;
  const capture = async (name) => {
    const file = path.join(out, `${String(++shot).padStart(3, '0')}-${name}.png`);
    await cmd({ type: 'capture', path: file });
    for (let i = 0; i < 50 && !fs.existsSync(file); i++) await wait(100);
    const state = await app.evaluate(() => {
      const v = global.__blitzTest.state();
      return {
        loading: v.loading,
        error: v.error,
        native: v.native,
        client: v.clientIntegration,
        audio: v.audioIntegration,
      };
    });
    log('capture', name, JSON.stringify(state));
    return file;
  };
  const pixel = (file, x, y) =>
    app.evaluate(
      ({ nativeImage }, [f, x, y]) => {
        const img = nativeImage.createFromPath(f),
          size = img.getSize(),
          b = img.toBitmap();
        const i = (y * size.width + x) * 4;
        return [b[i + 2], b[i + 1], b[i]];
      },
      [file, x, y]
    );
  const run = async (steps) => {
    for (const step of steps) {
      if (step.loggedIn) {
        // A dark pixel at the title's class-art position means character selection.
        const file = await capture('state');
        const [r, g, b] = await pixel(file, step.loggedIn.at[0], step.loggedIn.at[1]);
        const signedIn = r < 100 && g < 100 && b < 120;
        log('signed in', signedIn);
        await run(signedIn ? step.loggedIn.then : step.loggedIn.else);
        continue;
      }
      if (step.wait) await wait(step.wait);
      if (step.capture) await capture(step.capture);
      if (step.click) await click(step.click);
      if (step.clear) {
        await key('End');
        for (let i = 0; i < step.clear; i++) await key('Backspace');
      }
      if (step.text) await typeText(step.text);
      if (step.secret) await typeText(String(secrets()[step.secret] || ''));
      if (step.key) await key(step.key);
      if (step.hold) {
        await input({ type: 'keyDown', keyCode: step.hold });
        await wait(step.ms || 500);
        await input({ type: 'keyUp', keyCode: step.hold });
      }
      if (step.states)
        for (let i = 0; i < step.states.n; i++) {
          await wait(step.states.every);
          log(
            'status',
            JSON.stringify(await app.evaluate(() => global.__blitzTest.state().native))
          );
        }
    }
  };
  await run(plan.steps);
  await capture('final');
  try {
    await app.evaluate(() => global.__blitzTest.shutdown());
  } catch {}
  await wait(1500);
  process.exit(0);
})().catch((e) => {
  log('error', e.stack || e);
  process.exit(1);
});
