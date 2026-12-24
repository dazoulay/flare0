import { h } from './dom.js';

// A small Markdown renderer that builds elements directly, so nothing in a reply is ever treated as HTML.
function inlineMarkdown(text) {
  const out = [];
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|\b_([^_\s][^_]*)_\b|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const [, code, bold, bold2, italic, italic2, label, url] = match;
    if (code != null) out.push(h('code', {}, code));
    else if (bold ?? bold2) out.push(h('strong', {}, inlineMarkdown(bold ?? bold2)));
    else if (italic ?? italic2) out.push(h('em', {}, inlineMarkdown(italic ?? italic2)));
    else out.push(h('a', { href: url, target: '_blank', rel: 'noopener' }, label));
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function markdown(text) {
  const lines = String(text).replace(/\r/g, '').split('\n');
  const blocks = [];
  const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
  const bullet = /^\s*[-*+]\s+(.*)$/;
  const numbered = /^\s*\d+[.)]\s+(.*)$/;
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
      blocks.push(h('h3', {}, inlineMarkdown(line.replace(/^#{1,6}\s+/, '').replace(/\s+#+$/, ''))));
      i++;
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push(h('hr', {}));
      i++;
    } else if (/^\s*>/.test(line)) {
      const quote = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) quote.push(lines[i].replace(/^\s*>\s?/, ''));
      blocks.push(h('blockquote', {}, markdown(quote.join('\n'))));
    } else if (line.includes('|') && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '')) {
      const head = cells(line);
      const rows = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]));
      blocks.push(
        h('div', { class: 'scroll', role: 'region', 'aria-label': 'Table', tabindex: '0' }, h('table', {}, h('thead', {}, h('tr', {}, head.map((cell) => h('th', { scope: 'col' }, inlineMarkdown(cell))))), h('tbody', {}, rows.map((row) => h('tr', {}, row.map((cell) => h('td', {}, inlineMarkdown(cell)))))))),
      );
    } else if (bullet.test(line) || numbered.test(line)) {
      const kind = bullet.test(line) ? bullet : numbered;
      const items = [];
      for (; i < lines.length && (kind.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length)); i++) {
        const match = lines[i].match(kind);
        if (match) items.push([match[1]]);
        else items.at(-1).push(lines[i].trim());
      }
      blocks.push(h(kind === bullet ? 'ul' : 'ol', {}, items.map((item) => h('li', {}, inlineMarkdown(item.join(' '))))));
    } else {
      const para = [];
      for (; i < lines.length && lines[i].trim() && !/^\s*(```|#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/.test(lines[i]); i++) para.push(lines[i]);
      if (!para.length) para.push(lines[i++]);
      blocks.push(h('p', {}, para.flatMap((text, index) => [index ? h('br', {}) : null, ...inlineMarkdown(text)])));
    }
  }
  return blocks;
}
