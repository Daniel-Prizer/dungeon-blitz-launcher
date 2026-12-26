'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { readSWF, writeSWF, encodeTag } = require('../src/legacy/swf-contract.cjs');
const { adaptiveClient, patchAdaptiveClient } = require('../src/legacy/adaptive-patch.cjs');
const { adaptClient } = require('../src/legacy/client-adapter.cjs');
const root = path.resolve(__dirname, '..');
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const source = path.join(root, '.test-tools/current-dec3/source.swf');
// Minesa's 3 Dec afternoon build changed both the display and the audio-mix
// hooked bodies; the recipe keeps a reviewed variant for each build.
const later = path.join(root, '.test-tools/current-dec3b/source.swf');
// The 3 Dec evening build (Sigil Store) binds two new artwork symbols in its
// SymbolClass tag; that tag was reviewed and added to the recipe's bindings.
const evening = path.join(root, '.test-tools/current-dec3c/source.swf');
// By 25 December Minesa had recompiled the sound manager, given the stage layout
// a configurable scale ceiling and bound four status icons.
const december = path.join(root, '.test-tools/current-dec25/source.swf');
const contract = path.join(root, 'runtime/game/resources/adaptive-contract-current.json');
const available = fs.existsSync(source) && fs.existsSync(contract);
const load = (file = source) => ({
  input: fs.readFileSync(file),
  recipe: JSON.parse(fs.readFileSync(contract, 'utf8')),
});
const main = (swf) =>
  swf.tags.find((tag) => tag.abc?.bodies.some((body) => body.name === 'Main.method_561'));
// Rewrites one game method body (a stand-in for an upstream change to it).
function mutate(input, name) {
  const swf = readSWF(input),
    tag = main(swf),
    body = tag.abc.bodies.find((value) => value.name === name);
  assert(body, name);
  const changed = Buffer.from(body.bytes);
  changed[body.codeOffset] ^= 1;
  return writeSWF(
    swf,
    swf.tags.map((value) =>
      value === tag
        ? encodeTag(
            82,
            Buffer.concat([
              tag.lead,
              tag.abc.prefix,
              ...tag.abc.bodies.map((other) => (other === body ? changed : other.bytes)),
            ])
          )
        : value.raw
    )
  );
}
const units = (recipe) => recipe.units.map((unit) => unit.name);

for (const [label, file] of [
  ['3 Dec morning', source],
  ['3 Dec afternoon', later],
  ['3 Dec evening', evening],
  ['25 Dec', december],
])
  test(
    `feature contract applies every unit to the ${label} client and changes only hooked bodies`,
    { skip: !available || !fs.existsSync(file) },
    () => checkComplete(load(file))
  );

test(
  'every SymbolClass tag of a client must be a reviewed binding',
  { skip: !available || !fs.existsSync(evening) },
  () => {
    const { recipe } = load();
    const tags = (file) =>
      readSWF(fs.readFileSync(file))
        .tags.filter((tag) => tag.type === 76)
        .map((tag) => hash(tag.raw));
    const [eveningTag] = tags(evening),
      [morningTag] = tags(source);
    assert.notEqual(eveningTag, morningTag);
    assert(recipe.bindings.includes(eveningTag) && recipe.bindings.includes(morningTag));
    // Without its reviewed tag the evening build is rejected whole; the earlier
    // builds still apply, and the reverse holds too.
    const without = (value) => ({
      ...recipe,
      bindings: recipe.bindings.filter((other) => other !== value),
    });
    assert.equal(adaptiveClient(fs.readFileSync(evening), without(eveningTag)), null);
    assert(adaptiveClient(fs.readFileSync(source), without(eveningTag)));
    assert.equal(adaptiveClient(fs.readFileSync(source), without(morningTag)), null);
    assert.equal(adaptiveClient(fs.readFileSync(source), { ...recipe, bindings: [] }), null);
  }
);

test(
  'one recipe holds a reviewed variant for each recent build of a changed body',
  { skip: !available || !fs.existsSync(later) },
  () => {
    const { recipe } = load();
    const bodyHash = (file, name) =>
      hash(
        main(readSWF(fs.readFileSync(file))).abc.bodies.find((body) => body.name === name).bytes
      );
    for (const name of ['Game.method_1946', 'SoundManager.method_103']) {
      const edit = recipe.units.flatMap((unit) => unit.edits).find((value) => value.name === name);
      const hashes = edit.variants.map((variant) => variant.delta.inputHash);
      assert(edit.variants.length <= 8);
      assert.equal(new Set(hashes).size, hashes.length, name);
      assert.notEqual(bodyHash(source, name), bodyHash(later, name), name);
      for (const file of [source, later]) assert(hashes.includes(bodyHash(file, name)), name);
    }
  }
);

test(
  'the 25 Dec layout keeps the computed raster scale in place of the new ceiling',
  { skip: !available || !fs.existsSync(evening) || !fs.existsSync(december) },
  () => {
    const layout = (file) => {
      const { input, recipe } = load(file);
      const body = (bytes) =>
        main(readSWF(bytes)).abc.bodies.find((value) => value.name === 'Main.method_561').bytes;
      return [body(input), body(adaptiveClient(input, recipe).bytes)];
    };
    const [before, after] = layout(december),
      [previous] = layout(evening);
    assert.notEqual(hash(before), hash(previous));
    // dup, iftrue, pop, pushdouble 1.25, convert_d, then setlocal3 becomes pop.
    const ceiling = Buffer.from('752a11030000292f1575', 'hex');
    const at = before.indexOf(ceiling),
      patched = after.indexOf(ceiling);
    assert(at > 0 && before.indexOf(ceiling, at + 1) < 0);
    assert.equal(before[at + ceiling.length], 0xd7);
    assert.equal(after[patched + ceiling.length], 0x29);
    // Four instructions restore the real stage size; nothing else grows.
    assert.equal(after.length, before.length + 6);
  }
);

function checkComplete({ input, recipe }) {
  {
    assert.equal(recipe.format, 3);
    const result = adaptiveClient(input, recipe);
    assert(result);
    assert.deepEqual(result.units, units(recipe));
    const edited = new Set(recipe.units.flatMap((unit) => unit.edits.map((edit) => edit.name)));
    const before = main(readSWF(input)).abc,
      after = main(readSWF(result.bytes)).abc;
    for (const body of before.bodies) {
      const output = after.bodies.find((other) => other.id === body.id);
      if (edited.has(body.name)) assert.notEqual(hash(output.bytes), hash(body.bytes), body.name);
      else assert.equal(hash(output.bytes), hash(body.bytes), body.name);
    }
    const original = readSWF(input),
      parsed = readSWF(result.bytes);
    for (const tag of original.tags)
      if (tag !== main(original))
        assert(parsed.tags.some((other) => hash(other.raw) === hash(tag.raw)));
    assert.deepEqual(patchAdaptiveClient(input, recipe), result.bytes);
    const adapted = adaptClient(input, 'https://dungeonblitzr.theminesa.studio/', {
      multiplayer: [recipe],
    });
    assert.equal(adapted.mode, 'contract');
    assert(adapted.display && adapted.audio);
    assert.equal(adapted.units.length, recipe.units.length);
  }
}

test(
  'packets are sent once per frame through a unit of its own',
  { skip: !available || !fs.existsSync(december) },
  () => {
    const { input, recipe } = load(december);
    const network = recipe.units.find((unit) => unit.name === 'network');
    assert.deepEqual(network.edits.map((edit) => edit.name).sort(), [
      'Connection.SendPacket',
      'Connection.method_205',
    ]);
    // The connection code is the same in every supported build.
    for (const file of [source, later, evening, december])
      if (fs.existsSync(file))
        assert(adaptiveClient(fs.readFileSync(file), recipe).units.includes('network'), file);
    const helper = recipe.helpers.filter((entry) =>
      Buffer.from(entry.data, 'base64').includes(Buffer.from('BlitzNet'))
    );
    assert.equal(helper.length, 1);
    for (const name of ['Sent', 'Flush', 'EXIT_FRAME', 'connected'])
      assert(Buffer.from(helper[0].data, 'base64').includes(Buffer.from(name)), name);
    // An upstream change to the sender leaves sending original, nothing else.
    const result = adaptiveClient(mutate(input, 'Connection.SendPacket'), recipe);
    assert.deepEqual(
      result.units,
      units(recipe).filter((name) => name !== 'network')
    );
  }
);

test(
  'an upstream change to a display guard keeps the audio units and the original display code',
  { skip: !available },
  () => {
    const { input, recipe } = load();
    const display = recipe.units.find((unit) => unit.name === 'display');
    const changed = mutate(input, display.guards[0].name);
    const result = adaptiveClient(changed, recipe);
    assert(result);
    assert(!result.units.includes('display'));
    assert.deepEqual(
      result.units,
      units(recipe).filter((name) => name !== 'display')
    );
    const before = main(readSWF(changed)).abc,
      after = main(readSWF(result.bytes)).abc;
    for (const edit of display.edits) {
      const body = before.bodies.find((value) => value.name === edit.name);
      assert.equal(
        hash(after.bodies.find((value) => value.id === body.id).bytes),
        hash(body.bytes),
        edit.name
      );
    }
    const adapted = adaptClient(changed, 'https://dungeonblitzr.theminesa.studio/', {
      multiplayer: [recipe],
    });
    assert.equal(adapted.display, false);
    assert.equal(adapted.audio, true);
  }
);

test(
  'an upstream change to one hooked sound owner drops only that unit',
  { skip: !available },
  () => {
    const { input, recipe } = load();
    const changed = mutate(input, 'Entity.TakeDamage');
    const result = adaptiveClient(changed, recipe);
    assert(result);
    assert.deepEqual(
      result.units,
      units(recipe).filter((name) => name !== 'audio:Entity.TakeDamage')
    );
  }
);

test(
  'changed pool entries, missing traits and invalid recipes are rejected',
  { skip: !available },
  () => {
    const { input, recipe } = load();
    // A body's referenced pool entry no longer matches its reviewed content.
    const pools = structuredClone(recipe);
    const owner = pools.units.find((unit) => unit.name === 'audio:Room.method_562');
    const body = main(readSWF(input)).abc.bodies.find((b) => b.name === 'Room.method_562');
    const { uses } = owner.edits[0].variants.find((v) => v.delta.inputHash === hash(body.bytes));
    const use = uses[0];
    use[2] = use[2].replace(/^./, (c) => (c === '0' ? '1' : '0'));
    assert.deepEqual(
      adaptiveClient(input, pools).units,
      units(recipe).filter((name) => name !== 'audio:Room.method_562')
    );
    // A trait the display helper relies on is missing from the client.
    const traits = structuredClone(recipe);
    traits.units[0].interface.push('0'.repeat(64));
    assert(!adaptiveClient(input, traits).units.includes('display'));
    // Whole-client checks stay strict.
    assert.equal(adaptiveClient(input, { ...recipe, format: 4 }), null);
    assert.equal(adaptiveClient(input, { ...recipe, leadHash: '0'.repeat(64) }), null);
    const helper = structuredClone(recipe);
    helper.helpers[0].hash = '0'.repeat(64);
    assert.equal(adaptiveClient(input, helper), null);
    // A client that already ships Blitz helpers is never patched twice.
    assert.equal(adaptiveClient(adaptiveClient(input, recipe).bytes, recipe), null);
  }
);

test(
  'the adapter prefers a complete reviewed contract over a partial feature contract',
  { skip: !available },
  () => {
    const nov13 = path.join(root, '.test-tools/current-nov13/source.swf');
    const exact = path.join(root, 'runtime/game/resources/adaptive-contract-nov13.json');
    if (!fs.existsSync(nov13) || !fs.existsSync(exact)) return;
    const { recipe } = load(),
      input = fs.readFileSync(nov13),
      reviewed = JSON.parse(fs.readFileSync(exact, 'utf8'));
    const partial = adaptiveClient(input, recipe);
    assert(partial && partial.units.length < recipe.units.length);
    const adapted = adaptClient(input, 'https://dungeonblitzr.theminesa.studio/', {
      multiplayer: [recipe, reviewed],
    });
    assert.deepEqual(adapted.units, ['all']);
    assert.equal(hash(adapted.patched), hash(patchAdaptiveClient(input, reviewed)));
  }
);

test(
  'the shipped input helper carries the auto-pet callbacks the launcher calls',
  { skip: !available },
  () => {
    const { recipe } = load();
    const helpers = recipe.helpers.map((entry) => Buffer.from(entry.data, 'base64'));
    for (const name of ['BlitzSetAutoPet', 'BlitzPetState', 'BlitzMount', 'BlitzAutorun'])
      assert(
        helpers.some((bytes) => bytes.includes(Buffer.from(name))),
        name
      );
    const legacy = fs.readFileSync(path.join(root, 'src/legacy/main.cjs'), 'utf8');
    assert.match(legacy, /BlitzSetAutoPet/);
    // The High FPS player rejects unknown commands, so the launcher only sends
    // auto-pet to the Original host.
    const runtime = fs.readFileSync(path.join(root, 'src/legacy-runtime.cjs'), 'utf8');
    assert.match(
      runtime,
      /!this\.nativePlayer &&\s*!this\.modern &&\s*\(!previous \|\| previous\.autoPet/
    );
  }
);
