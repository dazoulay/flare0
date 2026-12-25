import { h } from './dom.js';

// A small Markdown renderer that builds elements directly, so nothing in a reply is ever treated as HTML.
//
// `options` are for showing a whole document (a file of a project) rather than a reply:
//   doc      real heading levels, lines of a paragraph joined, a block of settings at the top kept apart
//   link     given an address that is not on the web, the attributes of a link to it, or null
//   picture  given an address and a description, the element that shows it, or null
const INLINE = /`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|\b_([^_\s][^_]*)_\b|~~([^~]+)~~|\[!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\]\(([^)\s]+)\)|(!?)\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<(https?:\/\/[^>\s]+)>/g;
const ON_THE_WEB = /^https?:\/\//i;

function inlineMarkdown(text, options) {
  const out = [];
  // A link to somewhere on the web, to a place the caller knows, or else the words as they were written.
  const linked = (address, kids, written) => {
    if (ON_THE_WEB.test(address)) return h('a', { href: address, target: '_blank', rel: 'noopener' }, kids);
    const attrs = options.link?.(address);
    // In a document a link that leads nowhere here keeps its words; in a reply it stays as written.
    return attrs ? h('a', attrs, kids) : options.doc ? kids : written;
  };
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const [written, code, bold, bold2, italic, italic2, struck, badge, badgeSrc, badgeTo, bang, label, address, bare] = match;
    if (code != null) out.push(h('code', {}, code));
    else if (bold ?? bold2) out.push(h('strong', {}, inlineMarkdown(bold ?? bold2, options)));
    else if (italic ?? italic2) out.push(h('em', {}, inlineMarkdown(italic ?? italic2, options)));
    else if (struck != null) out.push(h('s', {}, inlineMarkdown(struck, options)));
    else if (bare) out.push(h('a', { href: bare, target: '_blank', rel: 'noopener' }, bare));
    // A picture that is itself a link, as badges at the top of a page are.
    else if (badgeTo) out.push(linked(badgeTo, options.picture?.(badgeSrc, badge) ?? (badge || badgeTo), written));
    else if (bang) out.push(options.picture?.(address, label) ?? linked(address, label || address, written));
    else if (!label) out.push(written);
    else out.push(linked(address, inlineMarkdown(label, options), written));
    last = match.index + written.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const ITEM = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/;
const TICK = /^\[([ xX])\]\s+(.*)$/;

// Lists from their lines, each line with how far in it was written: one further in belongs to the
// item above it. A change between bullets and numbers at one depth starts a new list.
function lists(entries, options, from = 0, to = entries.length) {
  const out = [];
  const base = entries[from].indent;
  let list = null;
  let ordered = null;
  for (let at = from; at < to; ) {
    const entry = entries[at];
    let end = at + 1;
    while (end < to && entries[end].indent > base + 1) end++;
    if (!list || ordered !== entry.ordered) {
      ordered = entry.ordered;
      list = h(ordered ? 'ol' : 'ul', ordered && entry.start !== 1 ? { start: entry.start } : {});
      out.push(list);
    }
    const tick = entry.parts[0].match(TICK);
    const said = inlineMarkdown([tick ? tick[2] : entry.parts[0], ...entry.parts.slice(1)].join(' '), options);
    list.append(h('li', { class: tick ? 'task' : null }, tick ? h('input', { type: 'checkbox', checked: tick[1] !== ' ', disabled: true, 'aria-label': tick[1] !== ' ' ? 'Done' : 'Not done' }) : null, tick ? h('span', {}, said) : said, end > at + 1 ? lists(entries, options, at + 1, end) : null));
    at = end;
  }
  return out;
}

export function markdown(text, options = {}) {
  const { doc = false } = options;
  let source = String(text).replace(/\r/g, '');
  const blocks = [];
  if (doc) {
    // What a file says about itself before it begins, shown as written.
    const front = source.match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
    if (front) {
      blocks.push(h('pre', { class: 'front', role: 'region', 'aria-label': 'Settings of this file', tabindex: '0' }, h('code', {}, front[1])));
      source = source.slice(front[0].length);
    }
    source = source.replace(/<!--[\s\S]*?-->/g, '');
  }
  const lines = source.split('\n');
  const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
  const inline = (said) => inlineMarkdown(said, options);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
    } else if (/^\s*```/.test(line)) {
      const code = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      blocks.push(h('pre', { role: 'region', 'aria-label': 'Code', tabindex: '0' }, h('code', {}, code.join('\n'))));
    } else if (/^#{1,6}\s/.test(line)) {
      // In a reply every heading is the same small one. A document keeps its levels, under the sheet's own.
      const level = doc ? Math.min(line.match(/^#+/)[0].length + 2, 6) : 3;
      blocks.push(h(`h${level}`, {}, inline(line.replace(/^#{1,6}\s+/, '').replace(/\s+#+$/, ''))));
      i++;
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push(h('hr', {}));
      i++;
    } else if (/^\s*>/.test(line)) {
      const quote = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) quote.push(lines[i].replace(/^\s*>\s?/, ''));
      blocks.push(h('blockquote', {}, markdown(quote.join('\n'), { ...options, doc: false })));
    } else if (line.includes('|') && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '')) {
      const head = cells(line);
      const rows = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]));
      blocks.push(
        h('div', { class: 'scroll', role: 'region', 'aria-label': 'Table', tabindex: '0' }, h('table', {}, h('thead', {}, h('tr', {}, head.map((cell) => h('th', { scope: 'col' }, inline(cell))))), h('tbody', {}, rows.map((row) => h('tr', {}, row.map((cell) => h('td', {}, inline(cell)))))))),
      );
    } else if (ITEM.test(line)) {
      const entries = [];
      for (; i < lines.length; i++) {
        const item = lines[i].match(ITEM);
        if (item) entries.push({ indent: item[1].replace(/\t/g, '    ').length, ordered: item[2] != null, start: Number(item[2] ?? 1), parts: [item[3]] });
        else if (/^\s{2,}\S/.test(lines[i])) entries.at(-1).parts.push(lines[i].trim());
        else break;
      }
      blocks.push(...lists(entries, options));
    } else {
      const para = [];
      for (; i < lines.length && lines[i].trim() && !/^\s*(```|#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/.test(lines[i]); i++) para.push(lines[i]);
      if (!para.length) para.push(lines[i++]);
      // A reply breaks where its lines break. A document's lines are one paragraph, wrapped by whoever
      // wrote it, unless a line ends in two spaces or a backslash.
      blocks.push(h('p', {}, para.flatMap((said, index) => [index ? (doc && !/( {2}|\\)$/.test(para[index - 1]) ? ' ' : h('br', {})) : null, ...inline(doc ? said.replace(/( {2,}|\\)$/, '') : said)])));
    }
  }
  return blocks;
}
