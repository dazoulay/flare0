import { h, stat } from '../dom.js';
import { count, money } from '../format.js';

// What the deployed app has used on Cloudflare lately, and roughly what that costs.
export function costsPanel(project, { usage }) {
  const body = !usage
    ? [h('p', { class: 'muted' }, project.url ? 'Connect Cloudflare in Settings to see what this app uses.' : 'This app is not deployed, so it costs nothing to run.')]
    : usage.error
      ? [h('p', { class: 'error' }, usage.error)]
      : [
          h('div', { class: 'stats' }, stat(money(usage.estCostUsd), 'est. cost'), stat(count(usage.requests), 'requests billed'), stat(`${count(usage.cpuMs)} ms`, 'CPU time')),
          h('p', { class: 'muted' }, `Last ${usage.periodDays} days. How the app is being used is under Analytics.`),
          h('p', { class: 'muted' }, "The estimate uses Workers paid rates and ignores your plan's included allowance, so your real bill is usually lower. You pay Cloudflare directly."),
        ];
  return [h('section', { class: 'card stack' }, h('h2', {}, 'Costs'), body)];
}
