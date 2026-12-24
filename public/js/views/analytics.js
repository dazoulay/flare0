import { h, stat } from '../dom.js';
import { count } from '../format.js';

const day = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

// One measure, one bar per day. A single series, so it needs no legend: the heading names it.
// Every day in the span gets a bar, including the days with nothing, so gaps read as gaps.
function bars(days, key, label, periodDays) {
  const byDate = new Map(days.map((entry) => [entry.date, entry[key] ?? 0]));
  const dates = Array.from({ length: periodDays }, (_, back) => new Date(Date.now() - (periodDays - 1 - back) * 86_400_000).toISOString().slice(0, 10));
  const values = dates.map((date) => byDate.get(date) ?? 0);
  const top = Math.max(...values, 1);
  const readout = h('p', { class: 'chart-readout muted', 'aria-hidden': 'true' }, `Peak ${count(top)} ${label} in a day`);
  const rest = readout.textContent;
  const show = (at) => (readout.textContent = at == null ? rest : `${day(dates[at])}: ${count(values[at])} ${label}`);
  return h(
    'div',
    { class: 'chart' },
    h(
      'div',
      {
        class: 'chart-bars',
        role: 'group',
        'aria-label': `${label} per day over the last ${periodDays} days, peaking at ${count(top)}. Left and right arrows read each day.`,
        onpointerleave: () => show(null),
        // The chart is one stop for the Tab key; the arrow keys then move from day to day.
        onkeydown: (event) => {
          const days = [...event.currentTarget.children];
          const at = days.indexOf(document.activeElement);
          const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: days.length - 1 }[event.key];
          if (at < 0 || to == null || !days[to]) return;
          event.preventDefault();
          days[at].tabIndex = -1;
          days[to].tabIndex = 0;
          days[to].focus();
        },
      },
      values.map((value, at) => h('span', { class: 'chart-day', role: 'img', 'aria-label': `${day(dates[at])}: ${count(value)} ${label}`, tabindex: at === values.length - 1 ? '0' : '-1', onpointerenter: () => show(at), onfocus: () => show(at), onblur: () => show(null) }, h('i', { style: `height: ${value ? Math.max(3, (value / top) * 100) : 0}%` }))),
    ),
    h('div', { class: 'chart-axis muted' }, h('span', {}, day(dates[0])), h('span', {}, day(dates.at(-1)))),
    readout,
  );
}

// A short ranked list with a faint bar behind each row showing its share of the largest.
const ranked = (title, rows, key, unit) =>
  !rows.length
    ? null
    : h(
        'div',
        { class: 'stack' },
        h('h3', { class: 'kind' }, title),
        h('ul', { class: 'ranked' }, rows.map((row) => h('li', { style: `--share: ${Math.round((row[key] / Math.max(rows[0][key], 1)) * 100)}%` }, h('span', { class: 'what' }, row.name || 'Unknown'), h('b', {}, count(row[key])), h('span', { class: 'muted' }, unit)))),
      );

// Cloudflare's wording for a missing permission, replaced by what to change.
const explain = (message) =>
  /permission|not authorized|forbidden/i.test(message)
    ? 'Cloudflare refused: the API token flare0 uses cannot read visitor numbers for this domain. It needs the Zone permission "Analytics: Read", which is separate from the Account permission "Account Analytics: Read", and it must cover this domain. In Cloudflare, edit the token, add a Zone row with Analytics: Read, and include this domain under Zone Resources.'
    : message;

function visitorsCard(project, visitors) {
  const body = !visitors
    ? [h('p', { class: 'muted' }, project.url ? 'Visitor numbers come from a domain of your own. Give this app an address under Hosting, Overview to see them.' : 'This app is not live yet, so nobody has visited it.')]
    : visitors.error
      ? [h('p', { class: 'error' }, explain(visitors.error))]
      : [
          h('div', { class: 'stats' }, stat(count(visitors.visits), 'visits'), stat(count(visitors.requests), 'requests'), stat(count(Math.round(visitors.visits / visitors.periodDays)), 'visits a day')),
          bars(visitors.days, 'visits', 'visits', visitors.periodDays),
          ranked('Where from', visitors.countries, 'visits', 'visits'),
          ranked('Most opened pages', visitors.pages, 'requests', 'views'),
          h('p', { class: 'muted' }, `${visitors.domain}, last ${visitors.periodDays} ${visitors.periodDays === 1 ? 'day' : 'days'}${visitors.periodDays < 30 ? " (as far back as this domain's Cloudflare plan allows)" : ''}. Cloudflare counts a visit each time someone arrives from another site, a search or a direct link; it does not count individual people.`),
        ];
  return h('section', { class: 'card stack' }, h('h2', {}, 'Visitors'), body.filter(Boolean));
}

function trafficCard(project, traffic) {
  const body = !traffic
    ? [h('p', { class: 'muted' }, project.url ? 'Connect Cloudflare in Settings to see how this app is used.' : 'This app is not deployed, so there is nothing to measure yet.')]
    : traffic.error
      ? [h('p', { class: 'error' }, traffic.error)]
      : [
          h('div', { class: 'stats' }, stat(count(traffic.requests), 'requests'), stat(count(traffic.errors), 'errors', traffic.errors ? 'bad' : ''), stat(traffic.requests ? `${(100 - (traffic.errors / traffic.requests) * 100).toFixed(traffic.errors ? 2 : 0)}%` : '–', 'succeeded', traffic.errors ? '' : 'ok')),
          bars(traffic.days, 'requests', 'requests', traffic.periodDays),
          h('p', { class: 'muted' }, `Requests the app's own code handled in the last ${traffic.periodDays} days, using ${count(traffic.cpuMs)} ms of CPU time. Pages and files Cloudflare serves without running the code are not counted here.`),
        ];
  return h('section', { class: 'card stack' }, h('h2', {}, 'Requests'), body);
}

export const analyticsPanel = (project, _insights, _actions, analytics) => [visitorsCard(project, analytics?.visitors), trafficCard(project, analytics?.traffic)];
