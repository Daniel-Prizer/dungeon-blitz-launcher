'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { syncGameOptions, valid } = require('../src/game-options-sync.cjs');

const HOST = 'dungeonblitzr.theminesa.studio';
const ADDRESS = 'https://' + HOST + '/';
// Minimal AMF shared object with the game's options name.
function sol(marker) {
  const name = Buffer.from('dbSavedGameData'),
    body = Buffer.concat([
      Buffer.from('TCSO'),
      Buffer.from([0, 4, 0, 0, 0, 0, 0, name.length]),
      name,
      Buffer.from([0, 0, 0, 3]),
      Buffer.from(marker),
    ]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  return Buffer.concat([Buffer.from([0x00, 0xbf]), length, body]);
}
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'options-sync-'));
  const host = path.join(root, 'BlitzBrowser-Game'),
    native = path.join(root, 'native-player');
  const pepper = path.join(
    host,
    'Pepper Data/Shockwave Flash/WritableRoot/#SharedObjects/5BDX8EVQ',
    HOST
  );
  fs.mkdirSync(pepper, { recursive: true });
  return {
    root,
    host,
    native,
    original: path.join(pepper, 'dbSavedGameData.sol'),
    highFps: path.join(native, 'saves', HOST, 'dbSavedGameData.sol'),
    signIn: path.join(pepper, 'dbSavedData.sol'),
  };
}
const write = (file, bytes, seconds) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  fs.utimesSync(file, seconds, seconds);
};

test('the newest game options reach the other renderer in both directions', () => {
  const s = setup();
  try {
    write(s.original, sol('muted'), 1000);
    assert.equal(syncGameOptions(s.host, s.native, ADDRESS).copied.length, 1);
    assert.deepEqual(fs.readFileSync(s.highFps), sol('muted'));
    // High FPS changed the options later: Original receives them.
    write(s.highFps, sol('quiet music'), 2000);
    const result = syncGameOptions(s.host, s.native, ADDRESS);
    assert.equal(result.source, s.highFps);
    assert.deepEqual(fs.readFileSync(s.original), sol('quiet music'));
    // Equal content is left alone.
    assert.equal(syncGameOptions(s.host, s.native, ADDRESS).copied.length, 0);
  } finally {
    fs.rmSync(s.root, { recursive: true, force: true });
  }
});

test('sign-in data, invalid files and loopback or unknown addresses are never copied', () => {
  const s = setup();
  try {
    write(s.signIn, Buffer.from('sign-in'), 3000);
    write(s.original, Buffer.from('not a shared object'), 3000);
    assert.equal(syncGameOptions(s.host, s.native, ADDRESS), null);
    assert(!fs.existsSync(path.join(s.native, 'saves', HOST, 'dbSavedData.sol')));
    assert(!fs.existsSync(s.highFps));
    write(s.original, sol('muted'), 3000);
    for (const address of ['http://127.0.0.1:8123/', 'file:///C:/game/', 'not a url'])
      assert.equal(syncGameOptions(s.host, s.native, address), null);
    assert(!fs.existsSync(s.highFps));
    assert(valid(sol('x')));
    assert(!valid(Buffer.concat([sol('x'), Buffer.alloc(256 * 1024)])));
  } finally {
    fs.rmSync(s.root, { recursive: true, force: true });
  }
});
