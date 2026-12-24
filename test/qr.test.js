import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { qr, qrSvg } from '../public/js/qr.js';

const TUNNEL = 'https://quiet-maple-harbor-example.trycloudflare.com/#join=3f9a1c0b7d2e4a6f8b1c3d5e7f9a0b2c';
const LONG = 'https://quiet-maple-harbor-example.trycloudflare.com/projects/garden-planner/preview?session=3f9a1c0b7d2e4a6f8b1c3d5e7f9a0b2c&tab=build&from=phone&theme=dark#join=9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d-abcdefgh';
const NON_ASCII = 'https://例え.jp/こんにちは?q=café&naïve=ü&emoji=🚀';
// One text for each kind of code: the smallest, a typical address, and ones big enough to
// carry version information (version 7 and up).
const SAMPLES = ['hi', TUNNEL, NON_ASCII, 'a'.repeat(107), LONG, 'a'.repeat(412)];

const picture = (rows) => rows.map((row) => row.map((dark) => (dark ? '#' : '.')).join(''));
const fingerprint = (rows) => createHash('sha256').update(picture(rows).join('\n')).digest('hex');
const versionOf = (rows) => (rows.length - 17) / 4;

// Reads a number written into the code one module per bit, lowest bit first.
const readBits = (rows, places) => places.reduce((bits, [x, y], i) => bits | (rows[y][x] ? 1 << i : 0), 0);

// What is left after dividing by the generator of a check code: zero means no bit is wrong.
function remainder(value, length, generator) {
  const top = 32 - Math.clz32(generator);
  for (let i = length - 1; i >= top - 1; i--) {
    if ((value >>> i) & 1) value ^= generator << (i - top + 1);
  }
  return value;
}

// The two places the format information is written: around the top-left corner, and split
// between the top-right and bottom-left ones.
function formatCopies(rows) {
  const size = rows.length;
  const first = [];
  const second = [];
  for (let i = 0; i < 15; i++) {
    first.push(i < 6 ? [8, i] : i < 8 ? [8, i + 1] : i === 8 ? [7, 8] : [14 - i, 8]);
    second.push(i < 8 ? [size - 1 - i, 8] : [8, size - 15 + i]);
  }
  return [readBits(rows, first), readBits(rows, second)];
}

// Checks the format information is intact and returns the level and mask it names.
function format(rows) {
  const [first, second] = formatCopies(rows);
  assert.equal(first, second, 'both copies of the format information agree');
  const bits = first ^ 0x5412;
  assert.equal(remainder(bits, 15, 0x537), 0, 'the format check bits are right');
  return { level: bits >>> 13, mask: (bits >>> 10) & 7 };
}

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

// Reads the text back out of a version 1 code the way a scanner would, minus the error
// correction: undo the mask, collect the bits in zigzag order, then read length and bytes.
function readVersion1(rows, mask) {
  const fixed = (x, y) => (x <= 8 && y <= 8) || (x >= 13 && y <= 8) || (x <= 8 && y >= 13) || x === 6 || y === 6;
  const bits = [];
  for (let right = 20; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < 21; step++) {
      const y = upward ? 20 - step : step;
      for (const x of [right, right - 1]) {
        if (!fixed(x, y)) bits.push(rows[y][x] !== MASKS[mask](x, y) ? 1 : 0);
      }
    }
  }
  const number = (from, length) => parseInt(bits.slice(from, from + length).join(''), 2);
  const length = number(4, 8);
  const bytes = Uint8Array.from({ length }, (_, i) => number(12 + i * 8, 8));
  return { mode: number(0, 4), text: new TextDecoder().decode(bytes) };
}

test('a qr code is a square that grows by four modules with each version', () => {
  const sizes = [['hi', 21], ['a'.repeat(14), 21], ['a'.repeat(15), 25], ['a'.repeat(26), 25], ['a'.repeat(27), 29],
    [TUNNEL, 41], ['a'.repeat(106), 41], ['a'.repeat(107), 45], ['a'.repeat(180), 53], ['a'.repeat(181), 57], [LONG, 57], ['a'.repeat(412), 77]];
  for (const [text, size] of sizes) {
    const rows = qr(text);
    assert.equal(rows.length, size, `${text.length} characters`);
    for (const row of rows) {
      assert.equal(row.length, size);
      assert.ok(row.every((dark) => typeof dark === 'boolean'));
    }
  }
});

test('the smallest code that fits is chosen by bytes, not characters', () => {
  assert.equal(qr('é'.repeat(7)).length, 21);
  assert.equal(qr('é'.repeat(8)).length, 25);
  assert.equal(qr('').length, 21);
});

test('three corners carry a finder pattern with a light border, and the fourth does not', () => {
  const finder = ['#######', '#.....#', '#.###.#', '#.###.#', '#.###.#', '#.....#', '#######'];
  for (const text of SAMPLES) {
    const rows = picture(qr(text));
    const size = rows.length;
    const corner = (x, y, width = 7) => rows.slice(y, y + width).map((row) => row.slice(x, x + width));
    assert.deepEqual(corner(0, 0), finder);
    assert.deepEqual(corner(size - 7, 0), finder);
    assert.deepEqual(corner(0, size - 7), finder);
    assert.notDeepEqual(corner(size - 7, size - 7), finder);
    // The border: one light line along each inner side of every finder.
    for (let i = 0; i < 8; i++) {
      for (const [x, y] of [[7, i], [i, 7], [size - 8, i], [size - 8 + i, 7], [7, size - 8 + i], [i, size - 8]]) {
        assert.equal(rows[y][x], '.', `border at ${x},${y}`);
      }
    }
  }
});

test('timing patterns alternate dark and light between the finder patterns', () => {
  for (const text of SAMPLES) {
    const rows = qr(text);
    for (let i = 8; i < rows.length - 8; i++) {
      assert.equal(rows[6][i], i % 2 === 0, `row 6, column ${i}`);
      assert.equal(rows[i][6], i % 2 === 0, `column 6, row ${i}`);
    }
    assert.equal(rows[rows.length - 8][8], true, 'the module beside the bottom-left finder is always dark');
  }
});

test('format information passes its check and names level M and one of the eight masks', () => {
  const masks = new Set();
  for (const text of [...SAMPLES, ...Array.from({ length: 40 }, (_, i) => `https://example.com/${i}`)]) {
    const { level, mask } = format(qr(text));
    assert.equal(level, 0b00, 'level M is written as 00');
    masks.add(mask);
  }
  // Different texts suit different masks; always seeing the same one would mean none were compared.
  assert.ok(masks.size >= 3, `only masks ${[...masks]} were chosen`);
});

test('the mask named in the format information is the one applied to the data', () => {
  for (const text of ['hi', 'https://a.b', 'Zoë → 東', '', 'a'.repeat(14), ...Array.from({ length: 20 }, (_, i) => `flare0 ${i * 7}`)]) {
    const rows = qr(text);
    assert.equal(rows.length, 21);
    assert.deepEqual(readVersion1(rows, format(rows).mask), { mode: 0b0100, text });
  }
});

test('codes from version 7 up state their version twice, with valid check bits', () => {
  for (const text of ['a'.repeat(107), LONG, 'a'.repeat(412)]) {
    const rows = qr(text);
    const size = rows.length;
    const places = Array.from({ length: 18 }, (_, i) => [size - 11 + (i % 3), Math.floor(i / 3)]);
    const topRight = readBits(rows, places);
    const bottomLeft = readBits(rows, places.map(([x, y]) => [y, x]));
    assert.equal(topRight, bottomLeft);
    assert.equal(remainder(topRight, 18, 0x1f25), 0);
    assert.equal(topRight >>> 12, versionOf(rows));
  }
  assert.deepEqual(['a'.repeat(107), LONG, 'a'.repeat(412)].map((text) => versionOf(qr(text))), [7, 10, 15]);
});

test('the same text always gives the same code', () => {
  for (const text of SAMPLES) assert.deepEqual(qr(text), qr(text));
  assert.notDeepEqual(qr('hi'), qr('ho'));
});

// These exact codes were read back by an independent scanner library (jsQR) when the encoder
// was written, so a change here means the output no longer matches what was proven to scan.
test('codes that were checked with a real decoder have not changed', () => {
  assert.deepEqual(picture(qr('https://a.b')), [
    '#######..#.##.#######',
    '#.....#..#.#..#.....#',
    '#.###.#.#...#.#.###.#',
    '#.###.#.#..##.#.###.#',
    '#.###.#.#.#.#.#.###.#',
    '#.....#.#..#..#.....#',
    '#######.#.#.#.#######',
    '........#.#..........',
    '#.#####....#..#####..',
    '...#.#...############',
    '#..#..#.##..####..##.',
    '..##......####..###..',
    '....###.....#.#.##..#',
    '........#...#..####.#',
    '#######..###.#.#..##.',
    '#.....#.#......######',
    '#.###.#.####..####..#',
    '#.###.#.##..###.#.#..',
    '#.###.#.##..#.##..#..',
    '#.....#......#..###..',
    '#######.###.#.##.#.#.',
  ]);
  assert.equal(fingerprint(qr(TUNNEL)), '57222383615df0db3b2de70f3c9056136a7117551f8b3b1b95f4a5bfaeb43330');
  assert.equal(fingerprint(qr(LONG)), 'ad1f022b4ce350abd674711a85aba2f50db64f1892da1b3db8afb3d731618eb6');
  assert.equal(fingerprint(qr(NON_ASCII)), '5682a9ad075d0e46f0b7c8ce1b5ef36247c857664c94ad177fcf451483a7520c');
});

test('text too long for the largest supported code is refused in plain words', () => {
  assert.equal(qr('a'.repeat(412)).length, 77);
  assert.throws(() => qr('a'.repeat(413)), { name: 'Error', message: 'That is too long to show as a QR code: it takes 413 bytes and at most 412 fit.' });
  assert.throws(() => qr('é'.repeat(207)), /too long .* 414 bytes/);
  assert.throws(() => qrSvg('a'.repeat(5000)), /too long/);
});

test('the svg draws every dark module once, inside a white margin', () => {
  const rows = qr('hi');
  const svg = qrSvg('hi');
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 29 29" shape-rendering="crispEdges">/);
  assert.match(svg, /<rect width="29" height="29" fill="#fff"\/>/);
  assert.equal(svg.match(/<path /g).length, 1);
  assert.match(svg, /<path d="[^"]+" fill="#000"\/><\/svg>$/);

  // Rebuild the picture from the path: each piece is a one-module-high bar starting at x,y.
  const drawn = rows.map((row) => row.map(() => false));
  for (const [, x, y, width, back] of svg.matchAll(/M(\d+),(\d+)h(\d+)v1h-(\d+)z/g)) {
    assert.equal(width, back);
    for (let i = 0; i < Number(width); i++) {
      assert.equal(drawn[y - 4][x - 4 + i], false, 'no module is drawn twice');
      drawn[y - 4][x - 4 + i] = true;
    }
  }
  assert.deepEqual(drawn, rows);

  assert.match(qrSvg('hi', { margin: 0 }), /viewBox="0 0 21 21"/);
  assert.match(qrSvg('hi', { margin: 0 }), /d="M0,0h7v1h-7z/);
  assert.match(qrSvg(TUNNEL, { margin: 2 }), /viewBox="0 0 45 45"/);
});
