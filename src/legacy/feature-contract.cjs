'use strict';
// Update-tolerant client contract (format 3). Minesa ships client builds almost
// daily; most change game methods we never touch. Instead of pinning the whole
// client, each feature unit pins exactly what it relies on:
//   - every hooked method body byte-for-byte (a reviewed envelope),
//   - every constant-pool entry those bodies and our replacements reference,
//     compared by content rather than position,
//   - guard bodies whose behavior our helpers call into,
//   - the game traits (owner, name, kind, type/signature) our helpers and
//     inserted instructions use.
// A unit whose checks fail is left out and its methods stay original; the other
// units still apply. Stage geometry, the main ABC lead, root bindings (each
// SymbolClass tag must be a reviewed one) and the absence of game-supplied Blitz
// helpers remain whole-client checks. Replacements
// are build-reviewed deltas; nothing here scans or generates code.
const crypto = require('crypto');
const {
  readSWF,
  encodeTag,
  writeSWF,
  encodePools,
  integer,
  poolKinds,
  semanticReference,
} = require('./swf-contract.cjs');
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const HEX = /^[a-f0-9]{64}$/;
const MAIN = 'Main.method_561';

function relocated(kind, entry, map) {
  if (kind === 'namespaces') return [entry[0], map('strings', entry[1])];
  if (kind === 'nsSets') return entry.map((id) => map('namespaces', id));
  if (kind !== 'multinames') return entry;
  switch (entry[0]) {
    case 7:
    case 13:
      return [entry[0], map('namespaces', entry[1]), map('strings', entry[2])];
    case 15:
    case 16:
      return [entry[0], map('strings', entry[1])];
    case 9:
    case 14:
      return [entry[0], map('strings', entry[1]), map('nsSets', entry[2])];
    case 27:
    case 28:
      return [entry[0], map('nsSets', entry[1])];
    case 29:
      return [entry[0], ...entry.slice(1).map((id) => map('multinames', id))];
    case 17:
    case 18:
      return entry;
    default:
      throw Error('Unknown relocated multiname');
  }
}

function validRecipe(recipe) {
  return (
    recipe &&
    recipe.format === 3 &&
    HEX.test(recipe.preambleHash) &&
    HEX.test(recipe.leadHash) &&
    Array.isArray(recipe.bindings) &&
    recipe.bindings.length >= 1 &&
    recipe.bindings.length <= 16 &&
    recipe.bindings.every((value) => HEX.test(value)) &&
    Array.isArray(recipe.helpers) &&
    recipe.helpers.length >= 1 &&
    recipe.helpers.length <= 8 &&
    Array.isArray(recipe.units) &&
    recipe.units.length >= 1 &&
    recipe.units.length <= 64 &&
    recipe.pools &&
    typeof recipe.pools === 'object'
  );
}

// Returns { bytes, units: [names] } or null when nothing can be applied.
function patchFeatureClient(input, recipe, applyDelta) {
  try {
    if (!validRecipe(recipe)) return null;
    const swf = readSWF(input);
    if (hash(swf.preamble) !== recipe.preambleHash) return null;
    const candidates = swf.tags.filter((tag) => tag.abc?.bodies.some((b) => b.name === MAIN));
    if (candidates.length !== 1) return null;
    const main = candidates[0],
      abc = main.abc;
    if (hash(main.lead) !== recipe.leadHash) return null;
    // Every SymbolClass tag must be a reviewed one. A build that only binds new
    // artwork symbols needs its tag reviewed and added; the root class binding
    // can never change unnoticed.
    const bindings = swf.tags.filter((tag) => tag.type === 76).map((tag) => hash(tag.raw));
    if (!bindings.length || !bindings.every((value) => recipe.bindings.includes(value)))
      return null;
    for (const tag of swf.tags)
      if (
        tag.abc &&
        tag.abc.bodies.some((body) =>
          /^Blitz(Audio|Display|Input|FrameCounter|Net)\./.test(body.name)
        )
      )
        return null;
    // Appended helper symbols keep their content; their references into the
    // game's pools must resolve to identical entries.
    const pools = {},
      map = (kind, id) => {
        const original = recipe.pools[kind],
          current = abc.pools[kind];
        if (!Number.isInteger(id) || id < 0 || id >= original.count + original.append.length)
          throw Error('Invalid relocation reference');
        return id < original.count ? id : current.length + id - original.count;
      };
    for (const kind of poolKinds) {
      const original = recipe.pools[kind];
      if (
        !original ||
        !Number.isInteger(original.count) ||
        original.count < 1 ||
        !Array.isArray(original.append) ||
        original.append.length > 10000 ||
        !Array.isArray(original.appendHashes) ||
        original.appendHashes.length !== original.append.length
      )
        return null;
    }
    for (const kind of poolKinds)
      pools[kind] = [
        ...abc.pools[kind],
        ...recipe.pools[kind].append.map((entry) => relocated(kind, entry, map)),
      ];
    if (poolKinds.some((kind) => pools[kind].length > 100000)) return null;
    const appended = semanticReference(pools);
    for (const kind of poolKinds) {
      const base = abc.pools[kind].length;
      for (const [i, expected] of recipe.pools[kind].appendHashes.entries())
        if (appended(kind, base + i) !== expected) return null;
    }
    const current = abc.referenceHash,
      traits = new Set(abc.traitIndex.map((entry) => entry[1])),
      byName = new Map();
    for (const body of abc.bodies) byName.set(body.name, byName.has(body.name) ? null : body);
    const usesMatch = (uses) =>
      Array.isArray(uses) &&
      uses.length <= 5000 &&
      uses.every(
        ([kind, index, expected]) =>
          poolKinds.includes(kind) &&
          Number.isInteger(index) &&
          index > 0 &&
          index < abc.pools[kind].length &&
          typeof expected === 'string' &&
          current(kind, index).startsWith(expected) &&
          expected.length >= 32
      );
    const replacements = new Map(),
      applied = [];
    for (const unit of recipe.units) {
      try {
        if (
          !unit ||
          typeof unit.name !== 'string' ||
          !Array.isArray(unit.edits) ||
          !Array.isArray(unit.guards) ||
          !Array.isArray(unit.interface) ||
          unit.edits.length > 64 ||
          unit.guards.length > 64 ||
          unit.interface.length > 20000 ||
          !unit.interface.every((key) => traits.has(key))
        )
          continue;
        let ok = true;
        for (const guard of unit.guards) {
          const body = byName.get(guard.name);
          if (
            !body ||
            !Array.isArray(guard.hashes) ||
            guard.hashes.length > 8 ||
            !guard.hashes.includes(hash(body.bytes)) ||
            !usesMatch(guard.uses)
          ) {
            ok = false;
            break;
          }
        }
        const pending = new Map();
        for (const edit of ok ? unit.edits : []) {
          const body = byName.get(edit.name);
          if (
            !body ||
            replacements.has(body.id) ||
            pending.has(body.id) ||
            !Array.isArray(edit.variants) ||
            edit.variants.length < 1 ||
            edit.variants.length > 8
          ) {
            ok = false;
            break;
          }
          const bodyHash = hash(body.bytes),
            variant = edit.variants.find((entry) => entry?.delta?.inputHash === bodyHash);
          if (
            !variant ||
            !Array.isArray(variant.references) ||
            variant.references.length > 1000 ||
            !usesMatch(variant.uses)
          ) {
            ok = false;
            break;
          }
          const replacement = applyDelta(body.bytes, variant.delta);
          for (const ref of variant.references) {
            const old = integer(ref.index),
              value = integer(map(ref.pool, ref.index));
            if (
              !Number.isInteger(ref.offset) ||
              ref.offset < 0 ||
              ref.offset + old.length > replacement.length ||
              old.length !== value.length ||
              !replacement.subarray(ref.offset, ref.offset + old.length).equals(old)
            )
              throw Error('Relocation mismatch');
            value.copy(replacement, ref.offset);
          }
          pending.set(body.id, replacement);
        }
        if (!ok) continue;
        for (const [id, replacement] of pending) replacements.set(id, replacement);
        applied.push(unit.name);
      } catch (_) {
        // This unit stays original; others are unaffected.
      }
    }
    if (!applied.length) return null;
    const prefix = Buffer.concat([
        abc.prefix.subarray(0, 4),
        encodePools(pools),
        abc.prefix.subarray(abc.poolEnd),
      ]),
      data = Buffer.concat([
        main.lead,
        prefix,
        ...abc.bodies.map((body) => replacements.get(body.id) || body.bytes),
      ]);
    const helpers = recipe.helpers.map((entry) => {
      const raw = Buffer.from(entry.data, 'base64');
      if (raw.length > 1024 * 1024 || hash(raw) !== entry.hash) throw Error('Invalid helper');
      return raw;
    });
    const tags = [];
    let inserted = false;
    for (const tag of swf.tags) {
      if (!inserted && tag.type === 1) {
        tags.push(...helpers);
        inserted = true;
      }
      tags.push(tag === main ? encodeTag(82, data) : tag.raw);
    }
    if (!inserted) return null;
    const output = writeSWF(swf, tags),
      parsed = readSWF(output),
      outputMain = parsed.tags.filter((tag) => tag.abc?.bodies.some((b) => b.name === MAIN));
    if (outputMain.length !== 1) return null;
    const original = new Map(abc.bodies.map((body) => [body.id, body.bytes]));
    if (outputMain[0].abc.bodies.length !== abc.bodies.length) return null;
    for (const body of outputMain[0].abc.bodies) {
      const expected = replacements.get(body.id) || original.get(body.id);
      if (!expected || !body.bytes.equals(expected)) return null;
    }
    return { bytes: output, units: applied };
  } catch (_) {
    return null;
  }
}
module.exports = { patchFeatureClient };
