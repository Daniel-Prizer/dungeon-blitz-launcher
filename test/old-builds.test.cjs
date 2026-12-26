'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  { execFileSync, spawn } = require('node:child_process');
const { Updater } = require('../src/updater.cjs');
const helper = path.resolve(__dirname, '../runtime/UpdateInstaller.exe');
const BUILD = 'Dungeon Blitz Launcher-win32-x64';
function executable(dir, version) {
  const source = path.join(dir, `${version}.cs`),
    output = path.join(dir, `${version}.exe`);
  fs.writeFileSync(
    source,
    `[assembly:System.Reflection.AssemblyFileVersion("${version}.0")] public static class Fixture{public static void Main(){System.Threading.Thread.Sleep(60000);}}`
  );
  execFileSync(
    'C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe',
    ['/nologo', '/target:exe', `/out:${output}`, source],
    { windowsHide: true, stdio: 'pipe' }
  );
  return output;
}
// 0.2.0 is in use, 0.3.0 is the saved previous build, 0.10.0 runs, 0.11.0 is a
// newer build that an interrupted update left behind.
function installation(dir) {
  const root = path.join(dir, 'installed'),
    state = path.join(root, '.launcher-install');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'app-id.txt'), '00000000-0000-0000-0000-000000000000');
  fs.copyFileSync(executable(dir, '0.10.0'), path.join(root, 'Dungeon Blitz Launcher.exe'));
  fs.copyFileSync(executable(dir, '0.3.0'), path.join(root, 'Dungeon Blitz Launcher.previous.exe'));
  for (const version of ['0.1.0', '0.1.1', '0.2.0', '0.3.0', '0.10.0', '0.11.0']) {
    const build = path.join(root, 'release', version, BUILD);
    fs.mkdirSync(path.join(build, 'resources'), { recursive: true });
    fs.copyFileSync(path.join(dir, '0.3.0.exe'), path.join(build, 'Dungeon Blitz Launcher.exe'));
    fs.writeFileSync(path.join(build, 'resources/app.asar'), version);
    // Setup keeps the plugin's read-only mark; the window host writes a log.
    fs.chmodSync(path.join(build, 'resources/app.asar'), 0o444);
    fs.mkdirSync(path.join(build, 'resources/runtime'));
    fs.writeFileSync(path.join(build, 'resources/runtime/host-diagnostics.log'), 'log');
    fs.writeFileSync(
      path.join(state, `files-${version}.txt`),
      [
        'Dungeon Blitz Launcher.exe',
        `release/${version}/${BUILD}/Dungeon Blitz Launcher.exe`,
        `release/${version}/${BUILD}/resources/app.asar`,
      ].join('\r\n')
    );
  }
  fs.writeFileSync(path.join(root, 'release/0.1.1', 'my-notes.txt'), 'keep me');
  return root;
}
const versions = (root) => fs.readdirSync(path.join(root, 'release')).sort();
const prune = (root, version = '0.10.0') =>
  execFileSync(helper, ['prune', root, version], { windowsHide: true, stdio: 'pipe' });

test('old builds are removed; current, previous, newer, running and unknown files stay', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blitz-old-builds-'));
  let inUse;
  try {
    const root = installation(dir),
      state = path.join(root, '.launcher-install');
    // Only the current launcher may do this, and only with intact records.
    assert.throws(() => prune(root, '0.11.0'));
    assert.equal(versions(root).length, 6);
    const record = path.join(state, 'files-0.1.0.txt'),
      original = fs.readFileSync(record);
    fs.writeFileSync(record, 'release/../my-file.txt');
    assert.throws(() => prune(root));
    assert.equal(versions(root).length, 6);
    fs.writeFileSync(record, original);

    inUse = spawn(path.join(root, 'release/0.2.0', BUILD, 'Dungeon Blitz Launcher.exe'), [], {
      windowsHide: true,
      stdio: 'ignore',
    });
    await new Promise((resolve) => inUse.once('spawn', resolve));
    prune(root);
    assert.deepEqual(versions(root), ['0.1.1', '0.10.0', '0.11.0', '0.2.0', '0.3.0']);
    assert.deepEqual(fs.readdirSync(path.join(root, 'release/0.1.1')), ['my-notes.txt']);
    assert(fs.existsSync(path.join(root, 'release/0.2.0', BUILD, 'resources/app.asar')));
    for (const name of ['Dungeon Blitz Launcher.exe', 'Dungeon Blitz Launcher.previous.exe'])
      assert(fs.existsSync(path.join(root, name)));
    const previous = execFileSync(helper, ['previous', root], { windowsHide: true });
    assert.equal(previous.toString().trim(), '0.3.0', 'Restoring the previous version still works');

    inUse.kill();
    await new Promise((resolve) => inUse.once('exit', resolve));
    prune(root);
    assert(!fs.existsSync(path.join(root, 'release/0.2.0')));
    assert(!fs.existsSync(path.join(state, 'files-0.2.0.txt')));

    // A portable copy has no installation record and is left alone.
    fs.rmSync(path.join(state, 'app-id.txt'));
    fs.rmSync(path.join(root, 'Dungeon Blitz Launcher.previous.exe'));
    prune(root);
    assert(fs.existsSync(path.join(root, 'release/0.3.0')));
  } finally {
    inUse?.kill();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('finished update downloads are removed and closing stops the cleanup', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blitz-old-downloads-'));
  try {
    const root = installation(dir),
      cache = path.join(dir, 'updates');
    for (const name of ['stage-abc123', 'rollback-Zz9', 'something-else']) {
      fs.mkdirSync(path.join(cache, name, 'files'), { recursive: true });
      fs.writeFileSync(path.join(cache, name, 'payload.zip'), 'x');
    }
    const create = () =>
      new Updater({ current: '0.10.0', cache, installRoot: root, helper, enabled: false });
    const closing = create(),
      stopped = closing.removeOldBuilds();
    closing.stop();
    await stopped;
    assert(versions(root).includes('0.3.0') && versions(root).includes('0.10.0'));
    await create().removeOldBuilds();
    assert.deepEqual(fs.readdirSync(cache), ['something-else']);
    assert.deepEqual(versions(root), ['0.1.1', '0.10.0', '0.11.0', '0.3.0']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
