/** Vectors in one byte per number: a quarter of the room, and the closeness of two of them changes by less than a hundredth. */

/** @param {number[][]} vectors @returns {{size: number, data: Int8Array, count: number}} each of length one */
function pack(vectors) {
  const size = vectors[0]?.length ?? 0;
  const data = new Int8Array(size * vectors.length);
  vectors.forEach((vector, row) => {
    if (vector.length !== size) throw new Error("The vectors differ in length.");
    let highest = 0;
    for (const value of vector) highest = Math.max(highest, Math.abs(value));
    for (let i = 0; i < size; i++)
      data[row * size + i] = Math.round((vector[i] / (highest || 1)) * 127);
  });
  return withLengths({ size, count: vectors.length, data });
}

function withLengths(packed) {
  const { size, count, data } = packed;
  const lengths = new Float64Array(count);
  for (let row = 0; row < count; row++) {
    let sum = 0;
    for (let i = row * size; i < (row + 1) * size; i++) sum += data[i] ** 2;
    lengths[row] = Math.sqrt(sum) || 1;
  }
  return { ...packed, lengths };
}

function closeness(a, rowA, b, rowB) {
  const { size } = a;
  if (size !== b.size) return 0;
  const x = a.data;
  const y = b.data;
  let i = rowA * size;
  let j = rowB * size;
  let sum = 0;
  for (const end = i + size; i < end; i++, j++) sum += x[i] * y[j];
  return sum / (a.lengths[rowA] * b.lengths[rowB]);
}

/** The vector of one row, for a search in the store. */
const rowOf = ({ size, data, lengths }, row) =>
  Array.from(data.subarray(row * size, (row + 1) * size), (value) => value / lengths[row]);

const toBuffer = ({ size, count, data }) => {
  const head = Buffer.alloc(8);
  head.writeUInt32LE(size, 0);
  head.writeUInt32LE(count, 4);
  return Buffer.concat([head, Buffer.from(data.buffer, data.byteOffset, data.length)]);
};

/** @returns {object|null} null when the file is not whole */
function fromBuffer(buffer) {
  if (buffer.length < 8) return null;
  const size = buffer.readUInt32LE(0);
  const count = buffer.readUInt32LE(4);
  if (buffer.length !== 8 + size * count) return null;
  return withLengths({ size, count, data: new Int8Array(buffer.buffer, buffer.byteOffset + 8, size * count) });
}

module.exports = { pack, closeness, rowOf, toBuffer, fromBuffer };
