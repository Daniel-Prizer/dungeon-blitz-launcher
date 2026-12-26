'use strict';
// Builds the update-tolerant (format 3) multiplayer contract for one client.
//   node scripts/prepare-feature-contract.cjs <client.swf> [--base <recipe.json>]
// Unchanged hooked methods reuse their reviewed deltas. Hooked methods that
// upstream changed elsewhere are rebuilt offline by RebaseBuilder with the same
// anchors and hook counts. Changed guards are reported and their unit left out;
// they are never approved automatically.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const {
  readSWF,
  readABC,
  writeSWF,
  encodeTag,
  encodePools,
  integer,
  poolKinds,
  semanticReference,
} = require('../src/legacy/swf-contract.cjs');
const { adaptiveClient } = require('../src/legacy/adaptive-patch.cjs');
const { makeDelta } = require('./audio-delta.cjs');
const { patchAudio } = require('../src/legacy/audio-patch.cjs');
const zlib = require('node:zlib');

const root = path.resolve(__dirname, '..');
const resources = path.join(root, 'runtime/game/resources');
const output = path.join(resources, 'adaptive-contract-current.json');
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const main = (swf) => swf.tags.find((t) => t.abc?.bodies.some((b) => b.name === 'Main.method_561'));
const SHORT = 32;
const AUDIO_OWNERS = /^(Entity|ActivePower|CombatState|ChatBubble|class_130|Room)\./;

function applyDelta(bytes, delta) {
  const header = Buffer.alloc(8);
  header.write('CWS');
  header[3] = 10;
  header.writeUInt32LE(bytes.length + 8, 4);
  const patched = patchAudio(Buffer.concat([header, zlib.deflateSync(bytes)]), delta);
  assert(patched, 'Delta mismatch');
  return zlib.inflateSync(patched.subarray(8));
}
function unitOf(name) {
  if (name.startsWith('Connection.')) return 'network';
  if (name.startsWith('SoundManager.')) return 'audio-mix';
  if (AUDIO_OWNERS.test(name)) return 'audio:' + name;
  return 'display';
}
// Hook counts implied by the reviewed relocation records of each operation.
function hookCount(name, references) {
  if (name === 'Game.method_1946') return references === 2 ? 1 : null;
  if (name === 'Main.method_561') return references === 6 ? 1 : null;
  if (name.startsWith('Connection.')) return references === 2 ? 1 : null;
  if (name === 'SoundManager.method_1017') return (references - 2) / 2;
  if (name.startsWith('SoundManager.')) return references / 2;
  if (AUDIO_OWNERS.test(name)) return references / 4;
  return null;
}
function normalize(recipe) {
  if (recipe.format === 3)
    return {
      ...recipe,
      edits: recipe.units.flatMap((u) => u.edits),
      guards: recipe.units.flatMap((u) => u.guards),
    };
  assert.equal(recipe.format, 2);
  return {
    preambleHash: recipe.preambleHash,
    leadHash: recipe.leadHash,
    bindings: recipe.bindings,
    helpers: recipe.helpers,
    pools: Object.fromEntries(
      Object.entries(recipe.pools).map(([k, v]) => [k, { count: v.count, append: v.append }])
    ),
    edits: recipe.bodies.map((e) => ({
      name: e.name,
      variants: [e, ...(e.variants || [])].map((v) => ({
        delta: v.delta,
        references: v.references,
      })),
    })),
    guards: recipe.guards.map((g) => ({ name: g.name, hashes: [g.hash] })),
  };
}
// Adds the network unit to a base recipe that predates it: its helper symbols
// go behind the existing appended ones, so earlier virtual indices keep their
// meaning. Both methods are then rebased, and --helper BlitzNet compiles the
// real helper over this stub.
function ensureNetwork(base) {
  if (base.edits.some((e) => e.name === 'Connection.SendPacket')) return;
  const { strings, multinames } = base.pools;
  for (const name of ['BlitzNet', 'Sent', 'Flush']) {
    multinames.append.push([7, 1, strings.count + strings.append.length]);
    strings.append.push(Buffer.from(name).toString('base64'));
  }
  const stub = require('./helper-stub.cjs').stubTag('BlitzNet');
  base.helpers = [...base.helpers, { hash: hash(stub), data: stub.toString('base64') }];
  for (const name of ['Connection.SendPacket', 'Connection.method_205'])
    base.edits.push({ name, variants: [{ delta: { inputHash: '' }, references: [0, 0] }] });
}
function helperABC(raw) {
  const header = raw.readUInt16LE(0),
    long = (header & 63) === 63,
    data = raw.subarray(long ? 6 : 2);
  assert.equal(header >> 6, 82);
  return readABC(data.subarray(data.indexOf(0, 4) + 1));
}
function multinameNames(abc) {
  const strings = abc.pools.strings.map((s) => (s ? Buffer.from(s, 'base64').toString() : ''));
  const names = new Set();
  for (const m of abc.pools.multinames.slice(1))
    if ([7, 13].includes(m[0])) names.add(strings[m[2]]);
    else if ([9, 14, 15, 16].includes(m[0])) names.add(strings[m[1]]);
  names.delete('');
  return names;
}

// SymbolClass entries ("id=Class") of one tag, for binding review.
function symbolEntries(tag) {
  const d = tag.data,
    out = [];
  let p = 2;
  for (let i = d.readUInt16LE(0); i > 0; i--) {
    const id = d.readUInt16LE(p),
      end = d.indexOf(0, p + 2);
    out.push(id + '=' + d.subarray(p + 2, end).toString());
    p = end + 1;
  }
  return out;
}

function prepare(source, baseFile, reviewedBindings = []) {
  const dir = path.join(root, '.test-tools/feature-contract');
  fs.mkdirSync(dir, { recursive: true });
  const input = fs.readFileSync(source);
  const base = normalize(JSON.parse(fs.readFileSync(baseFile)));
  ensureNetwork(base);
  const swf = readSWF(input),
    tag = main(swf),
    abc = tag.abc;
  assert.equal(hash(swf.preamble), base.preambleHash, 'Stage geometry changed');
  assert.equal(hash(tag.lead), base.leadHash, 'Main ABC lead changed');
  // Every SymbolClass tag must be reviewed: the base's, or one passed with
  // --binding after checking that the root class entry is unchanged and the
  // other entries bind only new artwork. Newest first, sixteen at most.
  const added = [],
    unreviewed = [];
  for (const t of swf.tags.filter((t) => t.type === 76)) {
    const value = hash(t.raw);
    if (base.bindings.includes(value) || added.includes(value)) continue;
    if (reviewedBindings.includes(value)) added.push(value);
    else unreviewed.push(`${value}: ${symbolEntries(t).join(', ')}`);
  }
  if (unreviewed.length)
    throw Error(
      'Unreviewed SymbolClass tags; review them and re-run with --binding <hash>:\n' +
        unreviewed.join('\n')
    );
  const bindings = [...added, ...base.bindings].slice(0, 16);
  const byName = new Map();
  for (const b of abc.bodies) byName.set(b.name, byName.has(b.name) ? null : b);

  // Pools: current game pools plus the reviewed appended helper symbols.
  const map = (kind, id) =>
    id < base.pools[kind].count ? id : abc.pools[kind].length + id - base.pools[kind].count;
  const pools = {};
  for (const kind of poolKinds) {
    const p = base.pools[kind];
    pools[kind] = [
      ...abc.pools[kind],
      ...p.append.map((entry) => {
        if (kind === 'namespaces') return [entry[0], map('strings', entry[1])];
        if (kind === 'nsSets') return entry.map((i) => map('namespaces', i));
        if (kind !== 'multinames') return entry;
        if ([7, 13].includes(entry[0]))
          return [entry[0], map('namespaces', entry[1]), map('strings', entry[2])];
        if ([15, 16].includes(entry[0])) return [entry[0], map('strings', entry[1])];
        if ([9, 14].includes(entry[0]))
          return [entry[0], map('strings', entry[1]), map('nsSets', entry[2])];
        if ([27, 28].includes(entry[0])) return [entry[0], map('nsSets', entry[1])];
        if (entry[0] === 29) return [entry[0], ...entry.slice(1).map((i) => map('multinames', i))];
        return entry;
      }),
    ];
  }
  const semantic = semanticReference(pools);
  const appendHashes = Object.fromEntries(
    poolKinds.map((kind) => [
      kind,
      base.pools[kind].append.map((_, i) => semantic(kind, abc.pools[kind].length + i)),
    ])
  );
  const withPools = (bodies) =>
    writeSWF(
      swf,
      swf.tags.map((t) =>
        t === tag
          ? encodeTag(
              82,
              Buffer.concat([
                tag.lead,
                abc.prefix.subarray(0, 4),
                encodePools(pools),
                abc.prefix.subarray(abc.poolEnd),
                ...abc.bodies.map((b) => bodies.get(b.id) || b.bytes),
              ])
            )
          : t.raw
      )
    );

  // Classify hooked methods.
  const report = { reused: [], rebased: [], dropped: [], guardsChanged: [] };
  const replacements = new Map(); // id -> { name, bytes (virtual indices), references }
  const rebase = [];
  for (const edit of base.edits) {
    const body = byName.get(edit.name);
    if (!body) {
      report.dropped.push(edit.name + ' (missing or ambiguous)');
      continue;
    }
    const variant = edit.variants.find((v) => v.delta.inputHash === hash(body.bytes));
    if (variant) {
      replacements.set(body.id, {
        name: edit.name,
        bytes: applyDelta(body.bytes, variant.delta),
        references: variant.references,
      });
      report.reused.push(edit.name);
      continue;
    }
    const count = hookCount(edit.name, edit.variants[0].references.length);
    if (!Number.isInteger(count) || count < 1) {
      report.dropped.push(edit.name + ' (changed; needs manual review)');
      continue;
    }
    rebase.push({ name: edit.name, id: body.id, count });
  }
  const lib = path.join(root, '.test-tools/focus/ffdec/lib/*');
  const java = ['-Xmx768m', '-Djava.awt.headless=true', '-cp', dir + path.delimiter + lib];
  const run = (args) =>
    execFileSync('java', [...java, ...args], {
      windowsHide: true,
      stdio: 'inherit',
      timeout: 300000,
    });
  execFileSync(
    'javac',
    [
      '-cp',
      lib,
      '-d',
      dir,
      ...[
        'AudioPatchBuilder.java',
        'RebaseBuilder.java',
        'ContractReferences.java',
        'ContractUses.java',
      ].map((n) => path.join(__dirname, n)),
    ],
    { windowsHide: true, stdio: 'inherit', timeout: 300000 }
  );
  const augmented = path.join(dir, 'pools.swf'),
    sourceCopy = path.join(dir, 'source.swf');
  fs.writeFileSync(sourceCopy, input);
  fs.writeFileSync(augmented, withPools(new Map()));
  if (rebase.length) {
    const compiled = path.join(dir, 'rebased.swf'),
      refsFile = path.join(dir, 'refs.json');
    try {
      run(['RebaseBuilder', augmented, compiled, ...rebase.map((r) => `${r.name}=${r.count}`)]);
    } catch (error) {
      throw Error('Rebase failed; review the changed hooks manually: ' + error.message);
    }
    run(['ContractReferences', sourceCopy, compiled, refsFile]);
    const wrapped = main(readSWF(fs.readFileSync(compiled))).abc;
    assert.equal(hash(JSON.stringify(wrapped.pools)), hash(JSON.stringify(pools)), 'New symbols');
    const refs = JSON.parse(fs.readFileSync(refsFile));
    for (const r of rebase) {
      const fixed = wrapped.bodies.find((b) => b.id === r.id),
        bytes = Buffer.from(fixed.bytes);
      const references = refs
        .filter((x) => x.id === r.id)
        .map(({ offset, pool, index }) => {
          assert(index >= abc.pools[pool].length);
          const virtual = base.pools[pool].count + index - abc.pools[pool].length,
            from = integer(index),
            to = integer(virtual),
            at = fixed.codeOffset + offset;
          assert.equal(from.length, to.length, 'Relocation width');
          assert(bytes.subarray(at, at + from.length).equals(from));
          to.copy(bytes, at);
          return { offset: at, pool, index: virtual };
        });
      const previous = base.edits.find((e) => e.name === r.name).variants[0].references.length;
      assert.equal(references.length, previous, r.name + ' relocation count');
      replacements.set(r.id, { name: r.name, bytes, references });
      report.rebased.push(r.name);
    }
  }

  // Constant-pool dependencies of original and replaced bodies.
  const actual = new Map();
  for (const [id, r] of replacements) {
    const bytes = Buffer.from(r.bytes);
    for (const ref of r.references) integer(map(ref.pool, ref.index)).copy(bytes, ref.offset);
    actual.set(id, bytes);
  }
  const full = path.join(dir, 'full.swf');
  fs.writeFileSync(full, withPools(actual));
  const guards = base.guards.filter((g) => {
    const body = byName.get(g.name);
    if (body && g.hashes.includes(hash(body.bytes))) return true;
    report.guardsChanged.push(g.name);
    return false;
  });
  const editNames = [...replacements].map(([id, r]) => `${r.name}=${id}`);
  const guardNames = guards.map((g) => `${g.name}=${byName.get(g.name).id}`);
  const usesOriginal = path.join(dir, 'uses-original.json'),
    usesReplaced = path.join(dir, 'uses-replaced.json');
  run(['ContractUses', sourceCopy, usesOriginal, ...editNames, ...guardNames]);
  run(['ContractUses', full, usesReplaced, ...editNames]);
  const original = JSON.parse(fs.readFileSync(usesOriginal)),
    replaced = JSON.parse(fs.readFileSync(usesReplaced));
  const describe = (list) =>
    list
      .filter(([kind, index]) => index < abc.pools[kind].length)
      .map(([kind, index]) => [kind, index, abc.referenceHash(kind, index).slice(0, SHORT)]);
  const merge = (...lists) => {
    const seen = new Map();
    for (const list of lists) for (const u of list) seen.set(u[0] + ':' + u[1], u);
    return [...seen.values()].sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]));
  };

  // Interfaces: game traits our helpers and inserted instructions use, limited
  // to classes they name or whose methods carry the hooks.
  const strings = abc.pools.strings.map((s) => (s ? Buffer.from(s, 'base64').toString() : ''));
  const nameOf = (index) => {
    const m = abc.pools.multinames[index];
    if (!m) return '';
    if ([7, 13].includes(m[0])) return strings[m[2]];
    if ([9, 14, 15, 16].includes(m[0])) return strings[m[1]];
    return '';
  };
  const helperNames = { audio: new Set(), display: new Set(), network: new Set() };
  for (const helper of base.helpers) {
    const h = helperABC(Buffer.from(helper.data, 'base64'));
    const target = h.bodies.some((b) => b.name.startsWith('BlitzAudio.'))
      ? 'audio'
      : h.bodies.some((b) => b.name.startsWith('BlitzNet.'))
        ? 'network'
        : 'display';
    for (const n of multinameNames(h)) helperNames[target].add(n);
  }
  const interfaceFor = (names, owners) =>
    [
      ...new Set(
        abc.traitIndex
          .filter(([name, , owner]) => names.has(name) && (owner === '' || owners.has(owner)))
          .map(([, key]) => key)
      ),
    ].sort();

  const units = new Map();
  const unit = (name) => {
    if (!units.has(name))
      units.set(name, { name, edits: [], guards: [], names: new Set(), owners: new Set() });
    return units.get(name);
  };
  for (const [id, r] of replacements) {
    const u = unit(unitOf(r.name)),
      before = original[r.name],
      after = replaced[r.name],
      body = abc.bodies.find((b) => b.id === id);
    const key = (x) => x[0] + ':' + x[1];
    const known = new Set(before.map(key));
    for (const [kind, index] of after)
      if (
        kind === 'multinames' &&
        index < abc.pools.multinames.length &&
        !known.has(kind + ':' + index)
      )
        u.names.add(nameOf(index));
    u.owners.add(r.name.split('.')[0]);
    // Earlier reviewed variants stay (newest first, at most eight) so the
    // recipe keeps applying if Minesa rolls back or serves both builds.
    const inputHash = hash(body.bytes);
    const earlier = (base.edits.find((e) => e.name === r.name)?.variants || []).filter(
      (v) => v.delta?.inputHash !== inputHash && Array.isArray(v.uses)
    );
    u.edits.push({
      name: r.name,
      variants: [
        {
          delta: makeDelta(body.bytes, r.bytes),
          references: r.references,
          uses: merge(describe(before), describe(after)),
        },
        ...earlier,
      ].slice(0, 8),
    });
  }
  for (const g of guards) {
    const body = byName.get(g.name);
    unit('display').guards.push({
      name: g.name,
      hashes: [hash(body.bytes)],
      uses: describe(original[g.name]),
    });
  }
  const classNames = new Set(abc.traitIndex.filter((t) => t[2] === '').map((t) => t[0]));
  const result = [];
  for (const u of units.values()) {
    const helper = ['display', 'network'].includes(u.name) ? u.name : 'audio';
    const names = new Set([...u.names, ...helperNames[helper]]);
    const owners = new Set([...u.owners, ...[...names].filter((n) => classNames.has(n))]);
    result.push({
      name: u.name,
      edits: u.edits,
      guards: u.guards,
      interface: interfaceFor(names, owners),
    });
  }
  result.sort((a, b) =>
    a.name === 'display' ? -1 : b.name === 'display' ? 1 : a.name.localeCompare(b.name)
  );
  const recipe = {
    format: 3,
    sourceHash: hash(input),
    preambleHash: base.preambleHash,
    leadHash: base.leadHash,
    bindings,
    helpers: base.helpers,
    pools: Object.fromEntries(
      poolKinds.map((k) => [
        k,
        { count: base.pools[k].count, append: base.pools[k].append, appendHashes: appendHashes[k] },
      ])
    ),
    units: result,
  };

  // Verify: every unit applies, replaced bodies equal the built ones, all other
  // bodies and upstream tags are preserved.
  const patched = adaptiveClient(input, recipe);
  assert(patched, 'Contract must apply');
  assert.deepEqual(patched.units.sort(), result.map((u) => u.name).sort());
  const parsed = readSWF(patched.bytes),
    after = main(parsed).abc;
  for (const body of abc.bodies) {
    const expected = actual.get(body.id) || body.bytes;
    assert(after.bodies.find((b) => b.id === body.id).bytes.equals(expected), body.name);
  }
  for (const t of swf.tags) if (t !== tag) assert(parsed.tags.some((p) => p.raw.equals(t.raw)));
  fs.writeFileSync(output, JSON.stringify(recipe));
  return { recipe, report, enhanced: hash(patched.bytes) };
}

// Recompiles launcher helper classes (src/legacy/<Class>.as) against the
// current client with JPEXS and swaps only those helper tags into the recipe.
function compileHelpers(source, recipeFile, classes) {
  const dir = path.join(root, '.test-tools/feature-contract');
  const recipe = JSON.parse(fs.readFileSync(recipeFile));
  const patched = adaptiveClient(fs.readFileSync(source), recipe);
  assert(patched, 'Current contract must apply before helper compilation');
  let current = path.join(dir, 'helpers-0.swf');
  fs.writeFileSync(current, patched.bytes);
  const jar = path.join(root, '.test-tools/focus/ffdec/ffdec.jar');
  for (const [i, name] of classes.entries()) {
    assert(/^Blitz(Audio|Display|Input|FrameCounter|Net)$/.test(name), 'Unknown helper ' + name);
    let file = path.join(root, 'src/legacy', name + '.as');
    if (name === 'BlitzDisplay') {
      execFileSync('javac', ['-d', dir, path.join(__dirname, 'EmbedCompanionArt.java')], {
        windowsHide: true,
        stdio: 'inherit',
      });
      const embedded = path.join(dir, 'BlitzDisplay.as');
      execFileSync(
        'java',
        [
          '-Djava.awt.headless=true',
          '-cp',
          dir,
          'EmbedCompanionArt',
          path.join(root, 'assets/companion-frame.png'),
          file,
          embedded,
        ],
        { windowsHide: true, stdio: 'inherit' }
      );
      file = embedded;
    }
    const next = path.join(dir, `helpers-${i + 1}.swf`);
    const log = execFileSync(
      'java',
      ['-Xmx1g', '-Djava.awt.headless=true', '-jar', jar, '-replace', current, next, name, file],
      { windowsHide: true, encoding: 'utf8', timeout: 300000 }
    );
    assert(fs.existsSync(next) && !/SEVERE/.test(log), `JPEXS could not compile ${name}: ${log}`);
    current = next;
  }
  const before = readSWF(patched.bytes),
    after = readSWF(fs.readFileSync(current));
  assert.equal(before.tags.length, after.tags.length);
  const helperOf = (tag) =>
    tag.abc?.bodies.map((b) => /^(Blitz\w+)\./.exec(b.name)?.[1]).find(Boolean);
  for (const [i, tag] of before.tags.entries()) {
    const other = after.tags[i];
    if (tag.raw.equals(other.raw)) continue;
    const name = helperOf(tag);
    assert(
      name && classes.includes(name) && helperOf(other) === name,
      'Only requested helpers may change'
    );
    const entry = recipe.helpers.find((h) => Buffer.from(h.data, 'base64').equals(tag.raw));
    assert(entry, 'Changed tag is not a recipe helper');
    entry.data = other.raw.toString('base64');
    entry.hash = hash(other.raw);
    console.log(`Recompiled helper ${name}: ${tag.raw.length} -> ${other.raw.length} bytes`);
  }
  fs.writeFileSync(recipeFile, JSON.stringify(recipe));
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const take = (flag) => {
    const values = [];
    for (let at; (at = args.indexOf(flag)) >= 0;) values.push(args.splice(at, 2)[1]);
    return values;
  };
  const helpers = take('--helper');
  const reviewedBindings = take('--binding');
  const [base] = take('--base');
  const baseFile =
    base || (fs.existsSync(output) ? output : path.join(resources, 'adaptive-contract-nov13.json'));
  if (!args[0]) {
    console.error(
      'usage: node scripts/prepare-feature-contract.cjs <client.swf> [--base <recipe>] [--binding <sha256> ...] [--helper BlitzInput ...]'
    );
    process.exit(2);
  }
  let result = prepare(path.resolve(args[0]), baseFile, reviewedBindings);
  if (helpers.length) {
    compileHelpers(path.resolve(args[0]), output, helpers);
    // Recompute interface checks for the new helper code and re-verify.
    result = prepare(path.resolve(args[0]), output);
  }
  const { recipe, report, enhanced } = result;
  console.log(
    JSON.stringify(
      {
        source: recipe.sourceHash,
        enhanced,
        units: recipe.units.map(
          (u) =>
            `${u.name}: ${u.edits.length} edits, ${u.guards.length} guards, ${u.interface.length} traits`
        ),
        ...report,
      },
      null,
      1
    )
  );
}
module.exports = { prepare, compileHelpers };
