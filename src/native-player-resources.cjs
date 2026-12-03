'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { publicBytes, revalidatedBytes, originalAddress } = require('./game-source.cjs');
const { adaptClient } = require('./legacy/client-adapter.cjs');
const { paths: audioPaths, createAudioCache } = require('./native-player-audio.cjs');

const digest = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const recipes = [
  'adaptive-contract-current.json',
  'adaptive-contract-nov13.json',
  'adaptive-contract-effects-oct28.json',
  'adaptive-contract-backdrop-oct19.json',
  'adaptive-contract.json',
  'adaptive-contract-oct15.json',
  'adaptive-contract-oct16.json',
  'adaptive-contract-oct17.json',
  'adaptive-contract-recovery-oct17.json',
  'adaptive-contract-map-oct19.json',
];

function manifestFiles(xml) {
  const records = [];
  for (const match of xml.matchAll(/<File\s+([^<>]+?)\s*\/?\s*>/g)) {
    const attrs = Object.fromEntries(
      [...match[1].matchAll(/([A-Za-z]+)="([^"<>]*)"/g)].map((value) => [value[1], value[2]])
    );
    if (
      !attrs.Name ||
      !/^[a-z0-9]{1,12}$/.test(attrs.Version || '') ||
      !/^(?:sounds\/)?[A-Za-z0-9_]+\.(?:swf|swz|xml)$/.test(attrs.Name)
    )
      throw Error('Unsupported resource manifest entry');
    records.push({
      name: attrs.Name,
      pathname: '/p/' + attrs.Version + '/' + attrs.Name,
      stage: attrs.Stage,
    });
  }
  if (!records.length || records.length > 256) throw Error('Unexpected resource manifest size');
  return records;
}

async function prepare(root, address, signal, cacheDirectory) {
  const preparationSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(90000)])
    : AbortSignal.timeout(90000);
  const selected = originalAddress(address);
  if (!selected) throw Error('Native player requires an official multiplayer origin');
  const origin = new URL(selected).origin;
  const html = (await publicBytes(selected, 1024 * 1024, preparationSignal)).toString('utf8');
  const reference = html.match(
    /(?:const\s+swfUrl\s*=\s*`)(\/p\/[a-z0-9]+\/DungeonBlitz\.swf\?fv=[a-z0-9]+&gv=[a-z0-9]+&clientrev=swf-[a-f0-9]+)/
  )?.[1];
  if (!reference) throw Error('Public client reference changed');
  const sourceURL = new URL(reference, origin);
  const language = new URL(selected).searchParams.get('lang');
  if (language) sourceURL.searchParams.set('lang', language);
  const source = await publicBytes(sourceURL.href, 4 * 1024 * 1024, preparationSignal);
  const admission = require('./native-player-admission.json');
  const multiplayer = recipes
    .map((name) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(root, 'game/resources', name)));
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  const adapted = adaptClient(source, selected, { multiplayer });
  // Minesa updates the client almost daily. A build is admitted when it was
  // qualified exactly, or when every unit of the update-tolerant contract
  // applies (all hooked bodies, guards and helper interfaces unchanged).
  const qualified = admission.clients.includes(digest(source));
  const complete =
    adapted.mode === 'contract' &&
    adapted.display &&
    adapted.audio &&
    multiplayer.some(
      (recipe) => recipe.format === 3 && recipe.units.length === adapted.units.length
    );
  if (!adapted.patched || adapted.mode !== 'contract' || (!qualified && !complete))
    throw Error(
      'This game revision changed code the High FPS presentation relies on. Original rendering is active.'
    );
  if (qualified && !complete && digest(adapted.patched) !== admission.enhanced[digest(source)])
    throw Error(
      'The enhanced client changed after native qualification. Original rendering is active.'
    );

  const directory = path.resolve(cacheDirectory);
  fs.mkdirSync(directory, { recursive: true });
  const known = require('./gpu/assets.json').assets;
  const masterPath = path.posix.dirname(sourceURL.pathname) + '/masterFileList.xml';
  const master = await publicBytes(origin + masterPath, 1024 * 1024, preparationSignal);
  const entries = manifestFiles(master.toString('utf8'));
  const artworkNames = entries
    .filter((entry) => entry.name.endsWith('.swf'))
    .map((entry) => entry.name)
    .sort();
  if (!artworkNames.length || artworkNames.length > 256)
    throw Error('The native artwork manifest changed. Original rendering is active.');
  // Level libraries load on demand and are absent from masterFileList.xml.
  // Reviewed ones are preloaded; others are fetched from the origin on demand.
  const levels = levelFiles(known, admission.levels);
  const files = new Map([
    [sourceURL.pathname, { bytes: adapted.patched, type: 'application/x-shockwave-flash' }],
    [masterPath, { bytes: master, type: 'application/xml' }],
  ]);
  const evidence = [];
  let total = 0;
  // Origin validators for cached artwork, keyed by path. Only the path, the
  // content hash and the origin's ETag/Last-Modified are kept.
  const validatorFile = path.join(directory, 'validators.json');
  const validators = readValidators(validatorFile);
  const nextValidators = {};
  async function admitted(entry) {
    const expected = known.find((value) => value.name === entry.name);
    // Every launch asks the origin whether the file changed (it sends no-cache,
    // must-revalidate), so a same-path deployment is never hidden by the cache;
    // unchanged files are not downloaded again. Updated artwork is served as
    // published (content-addressed cache); the reviewed hash only records
    // whether it changed.
    const url = origin + entry.pathname;
    const previous = validators[entry.pathname];
    let cachedBytes = null;
    if (previous)
      try {
        const bytes = fs.readFileSync(path.join(directory, previous.sha256 + '.swf'));
        if (digest(bytes) === previous.sha256) cachedBytes = bytes;
      } catch {}
    let result = await revalidatedBytes(
      url,
      16 * 1024 * 1024,
      preparationSignal,
      cachedBytes ? previous : null
    );
    const current = result.notModified ? cachedBytes : result.bytes;
    const sha256 = digest(current);
    total += current.length;
    if (total > 256 * 1024 * 1024) throw Error('Native artwork budget exceeded');
    const cached = path.join(directory, sha256 + '.swf');
    if (!result.notModified) {
      let present = false;
      try {
        present = digest(fs.readFileSync(cached)) === sha256;
      } catch {}
      if (!present) fs.writeFileSync(cached, current, { flag: 'w' });
      result = { etag: result.etag, lastModified: result.lastModified };
    } else result = previous;
    if (result.etag || result.lastModified)
      nextValidators[entry.pathname] = {
        sha256,
        etag: result.etag || '',
        lastModified: result.lastModified || '',
      };
    files.set(entry.pathname, { file: cached, type: 'application/x-shockwave-flash' });
    evidence.push({
      name: entry.name,
      pathname: entry.pathname,
      sha256,
      bytes: current.length,
      reviewed: expected?.sha256 === sha256,
    });
  }
  const swfs = [...entries.filter((entry) => entry.name.endsWith('.swf')), ...levels];
  // Six bounded requests at a time, Chromium's per-host limit in Original; no
  // account endpoints, cookies or persisted sessions. Preloaded levels are an
  // optimization; a moved level is fetched on demand.
  for (let index = 0; index < swfs.length; index += 6)
    await Promise.all(
      swfs
        .slice(index, index + 6)
        .map((entry) =>
          levels.includes(entry) ? admitted(entry).catch(() => {}) : admitted(entry)
        )
    );
  writeValidators(validatorFile, nextValidators);
  // Artwork replaced by an update is no longer referenced; keep the cache to
  // the current deployment.
  const current = new Set(evidence.map((entry) => entry.sha256 + '.swf'));
  for (const name of fs.readdirSync(directory))
    if (/^[a-f0-9]{64}\.swf$/.test(name) && !current.has(name))
      try {
        fs.rmSync(path.join(directory, name), { force: true });
      } catch {}

  for (const entry of entries.filter((entry) => !entry.name.endsWith('.swf'))) {
    files.set(entry.pathname, {
      publicURL: origin + entry.pathname,
      type: entry.name.endsWith('.xml') ? 'application/xml' : 'application/octet-stream',
    });
  }
  // The original client requests these through the same selected asset origin.
  for (const name of ['devSettings.xml']) {
    const pathname = path.posix.dirname(sourceURL.pathname) + '/' + name;
    files.set(pathname, { publicURL: origin + pathname, type: 'application/xml' });
  }

  const token = crypto.randomBytes(32).toString('hex');
  const lifetime = new AbortController();
  for (const pathname of audioPaths) files.set(pathname, { audio: true, type: 'audio/mpeg' });
  const audio = createAudioCache((pathname) =>
    publicBytes(origin + pathname, 8 * 1024 * 1024, lifetime.signal)
  );
  // Art PNGs are small; keep each for the session (bounded) and refuse anything
  // that is not a PNG.
  const images = new Map();
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  async function publicImage(publicURL) {
    if (images.has(publicURL)) return images.get(publicURL);
    const bytes = await publicBytes(publicURL, 2 * 1024 * 1024, lifetime.signal);
    if (!bytes.subarray(0, 8).equals(PNG)) throw Error('Not a PNG');
    if (images.size < 128) images.set(publicURL, bytes);
    return bytes;
  }
  let brokerURL;
  const server = http.createServer(async (request, response) => {
    if (request.headers['x-blitz-resource-token'] !== token) {
      response.writeHead(403);
      return response.end();
    }
    if (request.method !== 'GET') {
      response.writeHead(405);
      return response.end();
    }
    let url;
    try {
      url = new URL(request.url, brokerURL);
    } catch {
      response.writeHead(400);
      return response.end();
    }
    if (url.origin !== brokerURL || url.username || url.password || url.hash) {
      response.writeHead(400);
      return response.end();
    }
    let resource = files.get(url.pathname);
    // Level libraries and artwork added after review: same origin, bounded names.
    if (!resource && /^\/p\/[a-z0-9]{1,12}\/[A-Za-z0-9_]{1,64}\.swf$/.test(url.pathname))
      resource = { publicURL: origin + url.pathname, type: 'application/x-shockwave-flash' };
    // Public PNG art the client loads by name from the same origin (art/<name>.png).
    if (!resource && /^\/p\/art\/[A-Za-z0-9_]{1,64}\.png$/.test(url.pathname))
      resource = { publicURL: origin + url.pathname, type: 'image/png', image: true };
    if (!resource) {
      response.writeHead(404);
      return response.end();
    }
    try {
      const bytes =
        resource.bytes ||
        (resource.audio ? await audio.load(url.pathname) : null) ||
        (resource.image ? await publicImage(resource.publicURL) : null) ||
        (resource.file
          ? fs.readFileSync(resource.file)
          : await publicBytes(resource.publicURL, 16 * 1024 * 1024, lifetime.signal));
      response.setHeader('Content-Type', resource.type);
      response.setHeader('Cache-Control', 'no-store');
      response.end(bytes);
    } catch {
      response.writeHead(502);
      response.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  brokerURL = 'http://127.0.0.1:' + server.address().port;
  let closed = false;
  return {
    sourceURL: sourceURL.href,
    tcpHost: admission.tcpHost,
    origin,
    brokerURL,
    token,
    movieURL: brokerURL + sourceURL.pathname + sourceURL.search,
    evidence: {
      sourceURL: sourceURL.href,
      sourceSha256: digest(source),
      enhancedSha256: digest(adapted.patched),
      mode: adapted.mode,
      qualified,
      artwork: evidence,
    },
    close: () => {
      if (closed) return;
      closed = true;
      audio.close();
      lifetime.abort();
      server.closeAllConnections();
      server.close();
    },
  };
}

const validatorText = (value) =>
  typeof value === 'string' && value.length <= 200 && /^[\x20-\x7e]*$/.test(value);

// A damaged or edited index only costs a full download: malformed entries are dropped.
function readValidators(file) {
  let parsed = null;
  try {
    if (fs.statSync(file).size <= 256 * 1024) parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  const result = {};
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return result;
  for (const [pathname, value] of Object.entries(parsed).slice(0, 512))
    if (
      /^\/p\/[a-z0-9]{1,12}\/[A-Za-z0-9_]{1,64}\.swf$/.test(pathname) &&
      value &&
      /^[a-f0-9]{64}$/.test(value.sha256) &&
      validatorText(value.etag) &&
      validatorText(value.lastModified) &&
      (value.etag || value.lastModified)
    )
      result[pathname] = {
        sha256: value.sha256,
        etag: value.etag,
        lastModified: value.lastModified,
      };
  return result;
}

function writeValidators(file, value) {
  try {
    fs.writeFileSync(file + '.tmp', JSON.stringify(value));
    fs.renameSync(file + '.tmp', file);
  } catch {}
}

function levelFiles(known, names) {
  if (
    !Array.isArray(names) ||
    !names.length ||
    names.length > 32 ||
    names.some((name) => !/^Levels[A-Za-z0-9]+\.swf$/.test(name))
  )
    throw Error('Invalid native level inventory');
  const levels = known
    .filter((entry) => names.includes(entry.name))
    .map((entry) => {
      if (
        !/^\/p\/[a-z0-9]+\/Levels[A-Za-z0-9]+\.swf$/.test(entry.path) ||
        path.posix.basename(entry.path) !== entry.name
      )
        throw Error('Invalid native level resource');
      return { name: entry.name, pathname: entry.path };
    });
  if (JSON.stringify(levels.map((entry) => entry.name).sort()) !== JSON.stringify(names))
    throw Error('The native level inventory changed. Original rendering is active.');
  return levels;
}

module.exports = { prepare, manifestFiles, levelFiles, readValidators };
