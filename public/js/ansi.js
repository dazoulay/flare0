// Draws a terminal screen captured with its colour codes. Only what Claude Code's interface
// uses is understood: foreground and background colours, bold, dim and inverse.

import { h } from './dom.js';

const BASIC = ['#2e2b28', '#d1524a', '#4f9d69', '#c9983d', '#4f7fd1', '#a565c9', '#3fa3a8', '#c9c4bb'];
const BRIGHT = ['#6f6a62', '#f0776f', '#74c98e', '#e8bb5c', '#7da2ee', '#c58be8', '#62c8cd', '#f1ede7'];

function xterm(n) {
  if (n < 8) return BASIC[n];
  if (n < 16) return BRIGHT[n - 8];
  if (n >= 232) return `rgb(${[0, 0, 0].map(() => 8 + (n - 232) * 10).join(',')})`;
  const level = (v) => (v ? 55 + v * 40 : 0);
  const i = n - 16;
  return `rgb(${level(Math.floor(i / 36))},${level(Math.floor(i / 6) % 6)},${level(i % 6)})`;
}

// Applies one "select graphic rendition" sequence, such as "1;38;5;208", to the current style.
function applyCodes(style, codes) {
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    const extended = () => {
      if (codes[i + 1] === 5) return xterm(codes[(i += 2)]);
      if (codes[i + 1] === 2) return `rgb(${codes[i + 2]},${codes[i + 3]},${codes[(i += 4)]})`;
      return null;
    };
    if (code === 0) Object.assign(style, { fg: null, bg: null, bold: false, dim: false, inverse: false });
    else if (code === 1) style.bold = true;
    else if (code === 2) style.dim = true;
    else if (code === 22) style.bold = style.dim = false;
    else if (code === 7) style.inverse = true;
    else if (code === 27) style.inverse = false;
    else if (code >= 30 && code <= 37) style.fg = BASIC[code - 30];
    else if (code >= 90 && code <= 97) style.fg = BRIGHT[code - 90];
    else if (code === 38) style.fg = extended();
    else if (code === 39) style.fg = null;
    else if (code >= 40 && code <= 47) style.bg = BASIC[code - 40];
    else if (code >= 100 && code <= 107) style.bg = BRIGHT[code - 100];
    else if (code === 48) style.bg = extended();
    else if (code === 49) style.bg = null;
  }
}

// `cursor` is { x, y } on the screen, drawn as a block so you can see where typing will land.
export function renderScreen(text, cursor = null) {
  // Hyperlink and other operating-system sequences carry nothing to draw.
  const clean = text.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '');
  const style = { fg: null, bg: null, bold: false, dim: false, inverse: false };
  const nodes = [];
  let line = 0;
  let column = 0;
  let cursorDrawn = !cursor;

  const styled = (chunk, extra = '') => {
    const plain = !extra && !style.fg && !style.bg && !style.bold && !style.dim && !style.inverse;
    if (plain) return chunk;
    const span = h('span', { class: extra }, chunk);
    const [fg, bg] = style.inverse ? [style.bg ?? 'var(--surface)', style.fg ?? 'var(--text)'] : [style.fg, style.bg];
    if (fg) span.style.color = fg;
    if (bg) span.style.backgroundColor = bg;
    if (style.bold) span.style.fontWeight = '700';
    if (style.dim) span.style.opacity = '0.6';
    return span;
  };
  // Adds text that sits on one line, cutting out the character under the cursor when it falls inside.
  const addOnLine = (chunk) => {
    const chars = [...chunk];
    const at = cursor && line === cursor.y ? cursor.x - column : -1;
    if (!cursorDrawn && at >= 0 && at < chars.length) {
      if (at) nodes.push(styled(chars.slice(0, at).join('')));
      nodes.push(styled(chars[at], 'cursor'));
      if (at + 1 < chars.length) nodes.push(styled(chars.slice(at + 1).join('')));
      cursorDrawn = true;
    } else if (chunk) nodes.push(styled(chunk));
    column += chars.length;
  };
  // The cursor often sits past the last character of its line, where there is nothing to cut out.
  const endLine = () => {
    if (!cursorDrawn && line === cursor.y) {
      nodes.push(' '.repeat(Math.max(0, cursor.x - column)), h('span', { class: 'cursor' }, ' '));
      cursorDrawn = true;
    }
  };
  const add = (chunk) => {
    chunk.split('\n').forEach((part, index) => {
      if (index) {
        endLine();
        nodes.push('\n');
        line++;
        column = 0;
      }
      addOnLine(part);
    });
  };

  let last = 0;
  for (const match of clean.matchAll(/\x1b\[([0-9;?]*)([A-Za-z])/g)) {
    add(clean.slice(last, match.index));
    if (match[2] === 'm') applyCodes(style, match[1] === '' ? [0] : match[1].split(';').map(Number));
    last = match.index + match[0].length;
  }
  add(clean.slice(last));
  if (cursor) {
    // Blank lines at the bottom are trimmed from the capture, so the cursor may be below the last one.
    while (!cursorDrawn && line < cursor.y) {
      nodes.push('\n');
      line++;
      column = 0;
    }
    endLine();
  }
  return nodes;
}
