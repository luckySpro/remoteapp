// QR code for short links: byte mode, error correction L, versions 1 to 10.
const EC = [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18]; // error correction bytes per block
const BLOCKS = [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4];
const TOTAL = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346];

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i += 1) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 128 ? 0x11d : 0);
}
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function errorBytes(data, count) {
  let gen = [1];
  for (let i = 0; i < count; i += 1) {
    const next = [...gen, 0];
    gen.forEach((value, k) => { next[k + 1] ^= mul(value, EXP[i]); });
    gen = next;
  }
  const rest = [...data, ...new Array(count).fill(0)];
  for (let i = 0; i < data.length; i += 1) {
    const factor = rest[i];
    if (factor) gen.forEach((value, k) => { rest[i + k] ^= mul(value, factor); });
  }
  return rest.slice(data.length);
}

function codewords(bytes, version) {
  const capacity = TOTAL[version] - EC[version] * BLOCKS[version];
  const bits = [];
  const put = (value, length) => { for (let i = length - 1; i >= 0; i -= 1) bits.push((value >> i) & 1); };
  put(4, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  bytes.forEach((byte) => put(byte, 8));
  put(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);
  const count = BLOCKS[version];
  const short = Math.floor(capacity / count);
  const blocks = [];
  for (let i = 0, at = 0; i < count; i += 1) {
    const length = short + (i >= count - (capacity % count) ? 1 : 0);
    blocks.push(data.slice(at, at + length));
    at += length;
  }
  const checks = blocks.map((block) => errorBytes(block, EC[version]));
  const out = [];
  for (let i = 0; i <= short; i += 1) for (const block of blocks) if (i < block.length) out.push(block[i]);
  for (let i = 0; i < EC[version]; i += 1) for (const check of checks) out.push(check[i]);
  return out;
}

const remainder = (value, bits, poly) => {
  let rest = value << bits;
  for (let i = 31 - Math.clz32(rest); rest && i >= bits; i = 31 - Math.clz32(rest)) rest ^= poly << (i - bits);
  return (value << bits) | rest;
};
const MASKS = [
  (y, x) => (y + x) % 2, (y) => y % 2, (y, x) => x % 3, (y, x) => (y + x) % 3,
  (y, x) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2, (y, x) => ((y * x) % 2) + ((y * x) % 3),
  (y, x) => (((y * x) % 2) + ((y * x) % 3)) % 2, (y, x) => (((y + x) % 2) + ((y * x) % 3)) % 2,
];

function penalty(grid) {
  const n = grid.length;
  let score = 0;
  let dark = 0;
  for (const at of [(a, b) => grid[a][b], (a, b) => grid[b][a]]) {
    for (let a = 0; a < n; a += 1) {
      let line = '';
      for (let b = 0; b < n; b += 1) line += at(a, b);
      for (const run of line.match(/0{5,}|1{5,}/g) || []) score += run.length - 2;
      for (const shape of ['10111010000', '00001011101']) for (let k = line.indexOf(shape); k >= 0; k = line.indexOf(shape, k + 1)) score += 40;
    }
  }
  for (let y = 0; y < n; y += 1) {
    for (let x = 0; x < n; x += 1) {
      dark += grid[y][x];
      if (y && x && grid[y][x] === grid[y - 1][x] && grid[y][x] === grid[y][x - 1] && grid[y][x] === grid[y - 1][x - 1]) score += 3;
    }
  }
  return score + Math.floor(Math.abs((dark * 20) / (n * n) - 10)) * 10;
}

/** Rows of 0 and 1, without a quiet zone. Null when the text is too long. */
export function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(text)];
  let version = 1;
  while (version <= 10 && bytes.length + (version < 10 ? 2 : 3) > TOTAL[version] - EC[version] * BLOCKS[version]) version += 1;
  if (version > 10) return null;
  const n = version * 4 + 17;
  const grid = Array.from({ length: n }, () => new Array(n).fill(0));
  const fixed = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (y, x, value) => {
    if (y < 0 || x < 0 || y >= n || x >= n) return;
    grid[y][x] = value ? 1 : 0;
    fixed[y][x] = true;
  };
  for (let i = 0; i < n; i += 1) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  const square = (cy, cx, size, light) => {
    for (let y = -size; y <= size; y += 1) for (let x = -size; x <= size; x += 1) set(cy + y, cx + x, !light.includes(Math.max(Math.abs(y), Math.abs(x))));
  };
  for (const [y, x] of [[3, 3], [3, n - 4], [n - 4, 3]]) square(y, x, 4, [2, 4]);
  const spots = version === 1 ? [] : version < 7 ? [6, n - 7] : [6, version * 2 + 8, n - 7];
  for (const y of spots) for (const x of spots) if (!(y === 6 && x === 6) && !(y === 6 && x === n - 7) && !(y === n - 7 && x === 6)) square(y, x, 2, [1]);
  if (version >= 7) {
    const info = remainder(version, 12, 0x1f25);
    for (let i = 0; i < 18; i += 1) {
      set(Math.floor(i / 3), n - 11 + (i % 3), (info >> i) & 1);
      set(n - 11 + (i % 3), Math.floor(i / 3), (info >> i) & 1);
    }
  }
  const format = (mask) => {
    const info = remainder(8 | mask, 10, 0x537) ^ 0x5412;
    for (let i = 0; i < 15; i += 1) {
      const bit = (info >> i) & 1;
      set(i < 6 ? i : i < 8 ? i + 1 : n - 15 + i, 8, bit);
      set(8, i < 8 ? n - 1 - i : i < 9 ? 7 : 14 - i, bit);
    }
    set(n - 8, 8, 1);
  };
  format(0);
  const bits = codewords(bytes, version).flatMap((byte) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => (byte >> i) & 1));
  let at = 0;
  for (let right = n - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let k = 0; k < n; k += 1) {
      const y = up ? n - 1 - k : k;
      for (const x of [right, right - 1]) if (!fixed[y][x]) grid[y][x] = bits[at++] || 0;
    }
  }
  const flip = (mask) => {
    for (let y = 0; y < n; y += 1) for (let x = 0; x < n; x += 1) if (!fixed[y][x] && MASKS[mask](y, x) === 0) grid[y][x] ^= 1;
  };
  let best = 0;
  let low = Infinity;
  for (let mask = 0; mask < 8; mask += 1) {
    flip(mask);
    format(mask);
    const score = penalty(grid);
    if (score < low) {
      low = score;
      best = mask;
    }
    flip(mask);
  }
  flip(best);
  format(best);
  return grid;
}

export function qrSvg(text, label) {
  const grid = qrMatrix(text);
  if (!grid) return '';
  let path = '';
  grid.forEach((row, y) => {
    for (let x = 0; x < row.length; x += 1) {
      const from = x;
      while (row[x]) x += 1;
      if (x > from) path += 'M' + from + ' ' + y + 'h' + (x - from) + 'v1h-' + (x - from) + 'z';
    }
  });
  return '<svg viewBox="0 0 ' + grid.length + ' ' + grid.length + '" role="img" aria-label="' + label + '" shape-rendering="crispEdges"><path d="' + path + '"/></svg>';
}
