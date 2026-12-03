'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { revalidatedBytes } = require('../src/game-source.cjs');
const { readValidators } = require('../src/native-player-resources.cjs');

function respond(status, body, headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    body: (async function* () {
      if (body) yield Buffer.from(body);
    })(),
  };
}

test('cached artwork is revalidated with the origin validators and replaced when it changed', async () => {
  const prior = global.fetch,
    seen = [];
  try {
    global.fetch = async (url, options) => {
      seen.push(options.headers || {});
      const match = options.headers?.['If-None-Match'] === '"v1"';
      return match
        ? respond(304)
        : respond(200, 'new artwork', {
            etag: '"v2"',
            'last-modified': 'Thu, 03 Dec 2026 10:00:00 GMT',
          });
    };
    const url = 'https://dungeonblitzr.theminesa.studio/p/cbp/UI_0.swf';
    assert.deepEqual(
      await revalidatedBytes(url, 1024, null, {
        etag: '"v1"',
        lastModified: 'Tue, 01 Dec 2026 00:00:00 GMT',
      }),
      { notModified: true }
    );
    assert.equal(seen[0]['If-None-Match'], '"v1"');
    assert.equal(seen[0]['If-Modified-Since'], 'Tue, 01 Dec 2026 00:00:00 GMT');
    const changed = await revalidatedBytes(url, 1024, null, { etag: '"v0"', lastModified: '' });
    assert.equal(changed.bytes.toString(), 'new artwork');
    assert.equal(changed.etag, '"v2"');
    assert.equal(changed.lastModified, 'Thu, 03 Dec 2026 10:00:00 GMT');
    // Without a cached copy nothing conditional is sent, and an unexpected 304 is not trusted.
    const fresh = await revalidatedBytes(url, 1024, null, null);
    assert.deepEqual(seen[2], {});
    assert.equal(fresh.bytes.toString(), 'new artwork');
    global.fetch = async () => respond(304);
    await assert.rejects(revalidatedBytes(url, 1024, null, null), /unavailable/);
    global.fetch = async () => respond(200, 'x'.repeat(2048));
    await assert.rejects(revalidatedBytes(url, 1024, null, null), /exceeds limit/);
  } finally {
    global.fetch = prior;
  }
});

test('the validator index keeps only bounded artwork paths, hashes and printable validators', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'validators-'));
  const file = path.join(dir, 'validators.json');
  const sha = 'a'.repeat(64);
  try {
    fs.writeFileSync(
      file,
      JSON.stringify({
        '/p/cbp/UI_0.swf': { sha256: sha, etag: '"x"', lastModified: '' },
        '/p/cbp/LevelsNR.swf': {
          sha256: sha,
          etag: '',
          lastModified: 'Fri, 27 Nov 2026 09:02:41 GMT',
        },
        '/p/cbp/../secret.swf': { sha256: sha, etag: '"x"', lastModified: '' },
        '/p/cbp/Login.swz': { sha256: sha, etag: '"x"', lastModified: '' },
        '/p/cbp/Bad.swf': { sha256: 'nothex', etag: '"x"', lastModified: '' },
        '/p/cbp/Inject.swf': { sha256: sha, etag: '"x"\r\nCookie: a', lastModified: '' },
        '/p/cbp/None.swf': { sha256: sha, etag: '', lastModified: '' },
      })
    );
    assert.deepEqual(Object.keys(readValidators(file)).sort(), [
      '/p/cbp/LevelsNR.swf',
      '/p/cbp/UI_0.swf',
    ]);
    fs.writeFileSync(file, 'not json');
    assert.deepEqual(readValidators(file), {});
    assert.deepEqual(readValidators(path.join(dir, 'missing.json')), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
