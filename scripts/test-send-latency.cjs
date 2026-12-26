'use strict';
// Packets must leave the Flash host in the frame that wrote them, even when
// frames are busy. Runs the real host and the shipped BlitzNet helper on the
// guarded inactive desktop against a local server; no account or game server.
//   node scripts/test-send-latency.cjs
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const dir = path.join(root, '.test-tools/send-latency');
const POLICY =
  '<?xml version="1.0"?><cross-domain-policy><allow-access-from domain="*" to-ports="*"/></cross-domain-policy>\0';

function build() {
  const { readSWF, writeSWF } = require('../src/legacy/swf-contract.cjs');
  const { stubTag } = require('./helper-stub.cjs');
  fs.mkdirSync(dir, { recursive: true });
  // JPEXS needs about a minute for both classes; reuse an identical build.
  const stamp = createHash('sha256');
  for (const name of ['src/legacy/BlitzNet.as', 'test/send-fixture/DungeonBlitz.as'])
    stamp.update(fs.readFileSync(path.join(root, name)));
  const digest = stamp.digest('hex'),
    stampFile = path.join(dir, 'build-stamp');
  if (fs.existsSync(stampFile) && fs.readFileSync(stampFile, 'utf8') === digest) return;
  const swf = readSWF(fs.readFileSync(path.join(root, '.test-tools/audio/fps-fixture.swf')));
  const tags = swf.tags.map((tag) => tag.raw);
  tags.splice(
    swf.tags.findIndex((tag) => tag.type === 1),
    0,
    stubTag('BlitzNet')
  );
  let current = path.join(dir, 'stub.swf');
  fs.writeFileSync(current, writeSWF(swf, tags));
  for (const [name, source] of [
    ['BlitzNet', 'src/legacy/BlitzNet.as'],
    ['DungeonBlitz', 'test/send-fixture/DungeonBlitz.as'],
  ]) {
    const next = path.join(dir, name + '.swf');
    execFileSync(
      'java',
      [
        '-Xmx768m',
        '-Djava.awt.headless=true',
        '-jar',
        path.join(root, '.test-tools/focus/ffdec/ffdec.jar'),
        '-replace',
        current,
        next,
        name,
        path.join(root, source),
      ],
      { windowsHide: true, stdio: 'ignore', timeout: 120000 }
    );
    current = next;
  }
  fs.writeFileSync(stampFile, digest);
}

const percentile = (values, share) =>
  values.length
    ? [...values].sort((a, b) => a - b)[Math.min(values.length - 1, (values.length * share) | 0)]
    : NaN;

async function run() {
  const fixture = fs.readFileSync(path.join(dir, 'DungeonBlitz.swf'));
  const results = {};
  let finish;
  const done = new Promise((resolve) => (finish = resolve));
  const game = net.createServer((socket) => {
    let text = '',
      result = null;
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      const now = Date.now();
      text += chunk.toString('latin1');
      if (text.startsWith('<policy-file-request/>')) {
        socket.end(POLICY);
        return;
      }
      const lines = text.split('\n');
      text = lines.pop();
      for (const line of lines) {
        const [kind, value, sent] = line.split(' ');
        if (kind === 'MODE')
          result = results[value] = { late: [], ordered: true, end: null, nested: 0 };
        else if (kind === 'P') {
          if (Number(value) !== result.late.length) result.ordered = false;
          result.late.push(now - Number(sent));
        } else if (kind === 'LOAD') result.nested = Math.max(result.nested, Number(value));
        else if (kind === 'END') result.end = Number(value);
      }
    });
    socket.on('close', () => {
      if (result && result === results.batched) finish();
    });
  });
  await new Promise((resolve) => game.listen(0, '127.0.0.1', resolve));
  const web = http.createServer((request, response) => {
    if (request.url.includes('.swf')) {
      response.setHeader('Content-Type', 'application/x-shockwave-flash');
      response.end(fixture);
      return;
    }
    response.setHeader('Content-Type', 'text/html');
    response.end(
      `<!doctype html><style>html,body,object,#game-container{margin:0;display:block;width:100vw;height:100vh;overflow:hidden}</style><div id="game-container"><object id="DungeonBlitz" type="application/x-shockwave-flash" data="/fixture.swf"><param name="movie" value="/fixture.swf"><param name="flashvars" value="port=${game.address().port}"><param name="allowScriptAccess" value="always"><param name="wmode" value="direct"></object></div>`
    );
  });
  await new Promise((resolve) => web.listen(0, '127.0.0.1', resolve));
  const { _electron: electron } = require('playwright');
  const env = { ...process.env, BLITZ_TEST_ACCELERATION: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [root, '--smoke-test', '--private-desktop'],
    env,
    cwd: root,
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => window.blitz);
    const call = (name, value) =>
      page.evaluate(([n, v]) => window.blitz.action(n, v), [name, value]);
    await call('save-settings', {
      gameURL: `http://127.0.0.1:${web.address().port}/`,
      autoUpdates: false,
      volume: 0,
    });
    await call('restart-game');
    await Promise.race([
      done,
      new Promise((_, reject) =>
        setTimeout(() => reject(Error('Send fixture timed out')), 45000).unref()
      ),
    ]);
  } finally {
    await app.close().catch(() => {});
    game.close();
    web.close();
  }
  const summary = Object.fromEntries(
    Object.entries(results).map(([mode, r]) => [
      mode,
      {
        packets: r.late.length,
        p50: percentile(r.late, 0.5),
        p90: percentile(r.late, 0.9),
        max: Math.max(...r.late),
        lastPacketArrived: r.end === r.late.length,
      },
    ])
  );
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(summary, null, 1));
  const batched = results.batched;
  assert(batched.late.length > 500, 'The fixture must send a game-like stream');
  assert(batched.nested > 30, 'The fixture must repeat EXIT_FRAME like a loading area');
  assert(batched.ordered, 'Packet order must not change');
  assert.equal(batched.end, batched.late.length, 'A packet written just before close must arrive');
  assert(summary.batched.p90 <= 100, `Batched packets were late: ${JSON.stringify(summary)}`);
}

if (process.env.BLITZ_PRIVATE_DESKTOP) {
  run().then(
    () => process.exit(0),
    (error) => {
      fs.writeFileSync(path.join(dir, 'failure.txt'), error.stack);
      process.exit(1);
    }
  );
} else {
  build();
  for (const name of ['result.json', 'failure.txt'])
    fs.rmSync(path.join(dir, name), { force: true });
  try {
    execFileSync(
      path.join(root, '.test-tools/PrivateDesktop.exe'),
      [process.execPath, __filename],
      {
        stdio: 'inherit',
        windowsHide: true,
        timeout: 90000,
      }
    );
  } catch (error) {
    const file = path.join(dir, 'failure.txt');
    throw fs.existsSync(file) ? Error(fs.readFileSync(file, 'utf8')) : error;
  }
  console.log('PASS packets leave on time', fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
}
