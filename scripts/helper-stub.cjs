'use strict';
const u = (value) => {
  const out = [];
  do {
    const b = value & 127;
    value >>>= 7;
    out.push(b | (value ? 128 : 0));
  } while (value);
  return Buffer.from(out);
};
const b = (...parts) => Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))));
const str = (s) => b(u(Buffer.byteLength(s)), Buffer.from(s));
// Minimal launcher-owned AS3 class definition, compiled against the reviewed
// client's definitions. No game code is included in this source stub.
function stubTag(className) {
  const pool = b([1, 1, 1, 3], str(className), str('Object'), [2, 0x16, 0, 1, 3, 7, 1, 1, 7, 1, 2]);
  const methods = b([3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const types = b([0, 1, 1, 2, 0, 0, 0, 0, 1, 0, 1, 2, 1, 1, 4, 1, 0]);
  const body = (index, stack, scope, code) =>
    b([index, stack, 1, scope, scope + 1], u(code.length), code, [0, 0]);
  const abc = b(
    [16, 0, 46, 0],
    pool,
    methods,
    types,
    [3],
    body(0, 1, 1, [0xd0, 0x30, 0xd0, 0x49, 0, 0x47]),
    body(1, 1, 1, [0xd0, 0x30, 0x47]),
    body(2, 2, 0, [0xd0, 0x30, 0x65, 0, 0x60, 2, 0x30, 0x60, 2, 0x58, 0, 0x1d, 0x68, 1, 0x47])
  );
  const payload = b([1, 0, 0, 0], Buffer.from(className + '\0'), abc),
    tagHeader = Buffer.alloc(6);
  tagHeader.writeUInt16LE((82 << 6) | 63);
  tagHeader.writeUInt32LE(payload.length, 2);
  return b(tagHeader, payload);
}
module.exports = { stubTag, concat: b };
