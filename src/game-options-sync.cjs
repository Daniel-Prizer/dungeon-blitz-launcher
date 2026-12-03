'use strict';
// The game keeps its own options (Sound and Music volume, mute, chat and combat-text toggles) in the
// Flash shared object dbSavedGameData. Original and High FPS use separate Flash storage, so before a
// multiplayer game starts the newest options file is copied to the other store. Sign-in data lives in
// dbSavedData and is never read or copied.
const fs = require('node:fs'),
  path = require('node:path');

const NAME = 'dbSavedGameData.sol';
const LIMIT = 256 * 1024;

// AMF shared-object header: 0x00 0xBF, length, "TCSO" and the object's own name.
function valid(bytes) {
  return (
    bytes.length >= 16 &&
    bytes.length <= LIMIT &&
    bytes[0] === 0x00 &&
    bytes[1] === 0xbf &&
    bytes.toString('latin1', 6, 10) === 'TCSO' &&
    bytes.includes(Buffer.from('dbSavedGameData'))
  );
}

// Option files for one game host: Original's Pepper Flash store (one randomly named folder per
// profile) and the High FPS save directory.
function locations(hostProfile, nativeProfile, host) {
  const result = [];
  const root = path.join(hostProfile, 'Pepper Data/Shockwave Flash/WritableRoot/#SharedObjects');
  let folders = [];
  try {
    folders = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^[A-Z0-9]{8}$/.test(entry.name));
  } catch {}
  for (const folder of folders) result.push(path.join(root, folder.name, host, NAME));
  result.push(path.join(nativeProfile, 'saves', host, NAME));
  return result;
}

function read(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > LIMIT) return null;
    const bytes = fs.readFileSync(file);
    return valid(bytes) ? { file, bytes, mtimeMs: stat.mtimeMs } : null;
  } catch {
    return null;
  }
}

function syncGameOptions(hostProfile, nativeProfile, address) {
  let host;
  try {
    const url = new URL(address);
    host = url.hostname;
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  } catch {
    return null;
  }
  // Only named game hosts; loopback singleplayer keeps its own options.
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || /^\d+(\.\d+){3}$/.test(host)) return null;
  const files = locations(hostProfile, nativeProfile, host);
  const present = files.map(read).filter(Boolean);
  if (!present.length) return null;
  const newest = present.reduce((a, b) => (b.mtimeMs > a.mtimeMs ? b : a));
  const copied = [];
  for (const file of files) {
    if (file === newest.file) continue;
    const current = present.find((value) => value.file === file);
    if (current && current.bytes.equals(newest.bytes)) continue;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temporary = file + '.blitz-sync';
      fs.writeFileSync(temporary, newest.bytes);
      fs.utimesSync(temporary, new Date(), new Date(newest.mtimeMs));
      fs.renameSync(temporary, file);
      copied.push(file);
    } catch {}
  }
  return { source: newest.file, copied };
}

module.exports = { syncGameOptions, valid };
