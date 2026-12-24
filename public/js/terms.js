// The terms of use, as they ship with this copy of flare0 (TERMS.md), shown in a sheet.

import { h, openSheet } from './dom.js';
import { markdown } from './markdown.js';

export async function termsSheet() {
  const body = h('div', { class: 'md terms' }, h('p', { class: 'muted' }, 'One moment…'));
  openSheet(h('div', { class: 'stack' }, h('h2', {}, 'Terms of use'), body));
  try {
    const res = await fetch('/terms.md');
    if (!res.ok) throw new Error();
    // The file's own title repeats the sheet's heading.
    body.replaceChildren(...markdown((await res.text()).replace(/^# .*\n/, '')));
  } catch {
    body.replaceChildren(h('p', { class: 'error', role: 'alert' }, 'The terms could not be opened. They are also in the file TERMS.md that comes with flare0.'));
  }
}
