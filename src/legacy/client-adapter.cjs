'use strict';
const { adaptiveClient } = require('./adaptive-patch.cjs'),
  { patchClient } = require('./client-patch.cjs'),
  { patchAudio } = require('./audio-patch.cjs');
function localAddress(address) {
  try {
    const u = new URL(address);
    return (
      !u.username &&
      !u.password &&
      u.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
    );
  } catch {
    return false;
  }
}
// Local contracts cannot enable a different adapter on a multiplayer origin.
// Every recipe keeps its own guards; format 3 recipes may apply a subset of
// their independent feature units (display, audio mix, sound-owner routes).
function adaptClient(bytes, address, { multiplayer, singleplayer, audioDeltas = [] }) {
  const contracts = Array.isArray(multiplayer) ? multiplayer.slice(0, 8) : [multiplayer];
  // Prefer a contract whose every unit applies; otherwise the most complete one.
  let adaptive = null;
  for (const recipe of contracts) {
    const result = adaptiveClient(bytes, recipe);
    if (!result) continue;
    const complete = result.units.includes('all') || result.units.length === recipe.units?.length;
    if (complete) {
      adaptive = result;
      break;
    }
    if (!adaptive || result.units.length > adaptive.units.length) adaptive = result;
  }
  if (!adaptive && localAddress(address)) adaptive = adaptiveClient(bytes, singleplayer);
  const units = adaptive?.units || [];
  const display = units.includes('all') || units.includes('display');
  const mix = units.includes('all') || units.includes('audio-mix');
  const presentation = adaptive?.bytes || patchClient(bytes),
    audio =
      (adaptive && mix && adaptive.bytes) ||
      (!adaptive &&
        presentation &&
        audioDeltas.map((delta) => patchAudio(presentation, delta)).find(Boolean));
  return {
    patched: audio || presentation,
    audio: !!audio,
    display: adaptive ? display : !!presentation,
    units,
    mode: adaptive ? 'contract' : presentation ? 'revision' : 'original',
  };
}
module.exports = { adaptClient, localAddress };
