// Makes a QR code from a piece of text, so a phone can scan an address shown on the screen.
// Runs unchanged in browsers and in Node. The text is stored as UTF-8 bytes at error
// correction level M (about 15% of the code can be damaged and it still reads), in the
// smallest of versions 1 to 15 that holds it. A "module" is one square of the code.

// For versions 1 to 15 at level M: how many correction bytes each block carries, and how many
// blocks the message is split into. Everything else about a version follows from its layout.
const CORRECTION_BYTES = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24];
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10];
const LARGEST_VERSION = 15;

// The eight standard patterns for flipping modules, so the code has no large blank or
// stripy areas that confuse a scanner. The scanner undoes the same pattern.
const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x, y) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

// Draws one module and marks it as part of the fixed layout, which data must not overwrite.
function set(grid, x, y, dark) {
  if (x < 0 || y < 0 || x >= grid.size || y >= grid.size) return;
  grid.dark[y][x] = dark;
  grid.fixed[y][x] = true;
}

// A square of concentric rings around a centre; `lightRings` says which rings are light.
function drawSquare(grid, cx, cy, reach, lightRings) {
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      const ring = Math.max(Math.abs(dx), Math.abs(dy));
      set(grid, cx + dx, cy + dy, !lightRings.includes(ring));
    }
  }
}

// Where the centres of the small alignment squares sit, along either axis.
function alignmentCentres(version, size) {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step = Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  const centres = [6];
  for (let at = size - 7; centres.length < count; at -= step) centres.splice(1, 0, at);
  return centres;
}

// Appends the check bits that let a scanner repair a misread number: the remainder of
// dividing `value` by `generator`, `length` bits long.
function withCheckBits(value, length, generator) {
  let rest = value;
  for (let i = 0; i < length; i++) rest = (rest << 1) ^ ((rest >>> (length - 1)) * generator);
  return (value << length) | rest;
}

// The format information says which level and mask were used. It is written twice, around
// the top-left corner and split between the other two, so one damaged copy does not matter.
function drawFormat(grid, mask) {
  // Level M is written as 00, which leaves just the mask number to protect.
  const bits = withCheckBits(mask, 10, 0x537) ^ 0x5412;
  const { size } = grid;
  for (let i = 0; i < 15; i++) {
    const dark = ((bits >>> i) & 1) === 1;
    const [x, y] = i < 6 ? [8, i] : i < 8 ? [8, i + 1] : i === 8 ? [7, 8] : [14 - i, 8];
    set(grid, x, y, dark);
    if (i < 8) set(grid, size - 1 - i, 8, dark);
    else set(grid, 8, size - 15 + i, dark);
  }
  set(grid, 8, size - 8, true);
}

// From version 7 up the code is big enough that it states its own version, twice.
function drawVersion(grid, version) {
  if (version < 7) return;
  const bits = withCheckBits(version, 12, 0x1f25);
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) === 1;
    const far = grid.size - 11 + (i % 3);
    const near = Math.floor(i / 3);
    set(grid, far, near, dark);
    set(grid, near, far, dark);
  }
}

// An empty code of the given version with every fixed pattern drawn and no data yet.
function blank(version) {
  const size = version * 4 + 17;
  const square = () => Array.from({ length: size }, () => new Array(size).fill(false));
  const grid = { size, dark: square(), fixed: square() };
  for (let i = 0; i < size; i++) {
    set(grid, i, 6, i % 2 === 0);
    set(grid, 6, i, i % 2 === 0);
  }
  // The three big corner squares, each with a light border one module wide.
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) drawSquare(grid, cx, cy, 4, [2, 4]);
  const centres = alignmentCentres(version, size);
  const last = centres.length - 1;
  centres.forEach((cy, row) => centres.forEach((cx, column) => {
    const onCorner = (row === 0 && column === 0) || (row === 0 && column === last) || (row === last && column === 0);
    if (!onCorner) drawSquare(grid, cx, cy, 2, [1]);
  }));
  // Any mask will do here: this only reserves the space, the real one is drawn later.
  drawFormat(grid, 0);
  drawVersion(grid, version);
  return grid;
}

// How many whole bytes fit in the modules that the fixed patterns leave free.
function bytesThatFit(grid) {
  const free = grid.fixed.flat().filter((taken) => !taken).length;
  return Math.floor(free / 8);
}

// The message as the standard lays it out: a marker for "bytes", the length, the bytes
// themselves, an end marker, then filler up to exactly `room` bytes.
function messageBytes(bytes, version, room) {
  const bits = [];
  const push = (value, length) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);
  push(0, Math.min(4, room * 8 - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  for (let filler = 0xec; bits.length < room * 8; filler ^= 0xec ^ 0x11) push(filler, 8);
  return Array.from({ length: room }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8).join(''), 2));
}

// Multiplies two bytes in the number system that Reed-Solomon correction works in.
function multiply(a, b) {
  let product = 0;
  for (let i = 7; i >= 0; i--) {
    product = (product << 1) ^ ((product >>> 7) * 0x11d);
    if ((b >>> i) & 1) product ^= a;
  }
  return product;
}

// The polynomial that correction bytes are a remainder of, for `count` correction bytes.
function correctionDivisor(count) {
  const divisor = new Array(count).fill(0);
  divisor[count - 1] = 1;
  let root = 1;
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < count; j++) {
      divisor[j] = multiply(divisor[j], root);
      if (j + 1 < count) divisor[j] ^= divisor[j + 1];
    }
    root = multiply(root, 2);
  }
  return divisor;
}

function correctionBytes(data, divisor) {
  const rest = divisor.map(() => 0);
  for (const byte of data) {
    const factor = byte ^ rest.shift();
    rest.push(0);
    divisor.forEach((coefficient, i) => (rest[i] ^= multiply(coefficient, factor)));
  }
  return rest;
}

// Splits the message into blocks, gives each its correction bytes, then deals the blocks out
// one byte at a time. That spreads each block across the code, so a smudge in one place costs
// every block a little instead of one block everything.
function withCorrection(data, version, total) {
  const count = BLOCKS[version - 1];
  const extra = CORRECTION_BYTES[version - 1];
  const shortLength = Math.floor(total / count) - extra;
  // When the bytes do not divide evenly, the last few blocks are one byte longer.
  const longBlocks = total % count;
  const divisor = correctionDivisor(extra);
  const blocks = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    const length = shortLength + (i >= count - longBlocks ? 1 : 0);
    const chunk = data.slice(at, (at += length));
    blocks.push({ chunk, check: correctionBytes(chunk, divisor) });
  }
  const out = [];
  for (let i = 0; i <= shortLength; i++) {
    for (const { chunk } of blocks) if (i < chunk.length) out.push(chunk[i]);
  }
  for (let i = 0; i < extra; i++) {
    for (const { check } of blocks) out.push(check[i]);
  }
  return out;
}

// Writes the bits into the free modules in the standard order: two columns at a time from the
// right edge, snaking up and then down. Any modules left over at the end stay light.
function placeData(grid, bytes) {
  const { size } = grid;
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    // Column 6 holds a timing pattern and is skipped entirely.
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < size; step++) {
      const y = upward ? size - 1 - step : step;
      for (const x of [right, right - 1]) {
        if (grid.fixed[y][x]) continue;
        grid.dark[y][x] = i < bytes.length * 8 && ((bytes[i >>> 3] >>> (7 - (i & 7))) & 1) === 1;
        i++;
      }
    }
  }
}

// A copy of the code with one mask applied to its data and that mask's number written in.
function masked(grid, mask) {
  const flip = MASKS[mask];
  const dark = grid.dark.map((row, y) => row.map((on, x) => (!grid.fixed[y][x] && flip(x, y) ? !on : on)));
  drawFormat({ ...grid, dark }, mask);
  return dark;
}

// Scores how hard a finished code is to scan, by the standard's four rules. Lower is better.
function penalty(rows) {
  const size = rows.length;
  const columns = rows.map((_, x) => rows.map((row) => row[x]));
  let score = 0;
  for (const line of [...rows, ...columns]) {
    const text = line.map((on) => (on ? '1' : '0')).join('');
    // Five or more of one colour in a row: 3 points, and 1 more for each module past five.
    for (const run of text.match(/0{5,}|1{5,}/g) ?? []) score += run.length - 2;
    // Anything that looks like a slice through a corner square, with four light modules on
    // either side, could fool a scanner into seeing a corner there: 40 points each.
    score += 40 * (text.match(/(?=10111010000|00001011101)/g) ?? []).length;
  }
  // Every two-by-two block of one colour: 3 points.
  for (let y = 0; y + 1 < size; y++) {
    for (let x = 0; x + 1 < size; x++) {
      const on = rows[y][x];
      if (on === rows[y][x + 1] && on === rows[y + 1][x] && on === rows[y + 1][x + 1]) score += 3;
    }
  }
  // Dark and light should be about even: 10 points for each full 5% away from half dark.
  const total = size * size;
  const darkCount = rows.flat().filter(Boolean).length;
  score += 10 * (Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1);
  return score;
}

// The code for `text` as rows of booleans, true for a dark module, without the white margin.
export function qr(text) {
  const bytes = new TextEncoder().encode(text);
  let room = 0;
  for (let version = 1; version <= LARGEST_VERSION; version++) {
    const grid = blank(version);
    const total = bytesThatFit(grid);
    room = total - BLOCKS[version - 1] * CORRECTION_BYTES[version - 1];
    const needed = 4 + (version < 10 ? 8 : 16) + bytes.length * 8;
    if (needed > room * 8) continue;
    placeData(grid, withCorrection(messageBytes(bytes, version, room), version, total));
    // Try all eight masks and keep the one that scans most easily.
    let best = null;
    for (let mask = 0; mask < MASKS.length; mask++) {
      const rows = masked(grid, mask);
      const score = penalty(rows);
      if (!best || score < best.score) best = { rows, score };
    }
    return best.rows;
  }
  // The largest version spends three bytes on the marker and the length.
  throw new Error(`That is too long to show as a QR code: it takes ${bytes.length} bytes and at most ${room - 3} fit.`);
}

// The code as an SVG picture, measured in modules so the page can show it at any size.
// `margin` is the white border, which scanners need to tell the code from its surroundings.
export function qrSvg(text, { margin = 4 } = {}) {
  const rows = qr(text);
  const side = rows.length + margin * 2;
  let path = '';
  rows.forEach((row, y) => {
    // One rectangle for each unbroken run of dark modules keeps the picture small.
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      const start = x;
      while (row[x + 1]) x++;
      path += `M${start + margin},${y + margin}h${x - start + 1}v1h${start - x - 1}z`;
    }
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" shape-rendering="crispEdges">`
    + `<rect width="${side}" height="${side}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}
