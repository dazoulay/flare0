import { renderScreen } from '../ansi.js';
import { api } from '../api.js';
import { announce, glyph, h, openSheet, returnKey, scrollPage, setTitle, sheet, swap, toast, view } from '../dom.js';
import { markdown } from '../markdown.js';
import { markSeen, recent } from '../home.js';
import { nav } from '../nav.js';
import { composerGrip } from '../panels.js';
import { chatsSheet, deleteSheet, modelSheet, statusChip, switchSheet, working } from '../sheets.js';
import { analyticsPanel } from './analytics.js';
import { architecturePanel } from './architecture.js';
import { changesSheet, codePanel } from './code.js';
import { costsPanel } from './costs.js';
import { hostingPanel } from './hosting.js';
import { lostCard } from './lost.js';
import { askedList, questionCard } from './questions.js';
import { securityPanel } from './security.js';
import { takeOverCard } from './takeover.js';
import { versionsPanel } from './versions.js';
import { waysSheet } from './ways.js';

// The views behind the Code and Hosting tabs, in the order they are offered.
const CODE_VIEWS = [['vers', 'Versions'], ['code', 'Files'], ['arch', 'Architecture'], ['safe', 'Security']];
const HOST_VIEWS = [['host', 'Overview'], ['stat', 'Analytics'], ['cost', 'Costs']];
const lastIn = new Map();
const RUN_LABEL = { setup: 'Setting up', deploy: 'Deploying', push: 'Push to GitHub', repo: 'Creating the repo', rewind: 'Rewinding', cloud: 'Setting up Cloudflare', mend: 'Putting the folder back' };

const MAX_FILES = 8;
const MAX_TOTAL_BYTES = 40_000_000;
const MAX_SIDE = 1600;
const VIDEO_FRAMES = 4;

const toJpeg = (source, width, height) => {
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(width * scale), height: Math.round(height * scale) });
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
};
const base64 = (text) => text.slice(text.indexOf(',') + 1);
// Rough size of what base64 text holds, to keep one prompt within what the server accepts.
const sizeOf = (file) => file.data.length * 0.75;

// Reads a picture and scales it down to something quick to send: { name, data } with base64 data.
async function shrink(file) {
  const bitmap = await createImageBitmap(file);
  const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  const name = type === 'image/png' ? file.name : file.name.replace(/\.[^.]*$/, '') + '.jpg';
  return { name, data: base64(toJpeg(bitmap, bitmap.width, bitmap.height).toDataURL(type, 0.85)) };
}

// Any other file is sent as it is.
const whole = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, data: base64(reader.result) });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

// Claude cannot watch a video, so a few still frames spread across it go along with it.
async function frames(file) {
  const video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, preload: 'auto' });
  const url = URL.createObjectURL(file);
  const until = (event) => new Promise((resolve, reject) => (video.addEventListener(event, resolve, { once: true }), video.addEventListener('error', reject, { once: true }), setTimeout(reject, 8000)));
  const taken = [];
  try {
    video.src = url;
    await until('loadeddata');
    // A recording with no stated length cannot be skipped through, so it gives its opening frame only.
    const length = Number.isFinite(video.duration) ? video.duration : 0;
    for (let at = 0; at < (length ? VIDEO_FRAMES : 1); at++) {
      if (length) {
        video.currentTime = ((at + 0.5) / VIDEO_FRAMES) * length;
        await until('seeked');
      }
      taken.push({ name: `${file.name}-frame-${at + 1}.jpg`, data: base64(toJpeg(video, video.videoWidth, video.videoHeight).toDataURL('image/jpeg', 0.8)) });
    }
  } catch {
    // A format this browser cannot play still goes along as a file, with whatever frames were taken.
  } finally {
    URL.revokeObjectURL(url);
  }
  return taken;
}

// Turns one chosen or dropped file into what gets sent: itself, and for a video its frames too.
async function prepare(file) {
  if (file.type.startsWith('video/')) return [await whole(file), ...(await frames(file))];
  if (/^image\/(png|jpeg|webp)$/.test(file.type)) return [await shrink(file).catch(() => whole(file))];
  return [await whole(file)];
}

// Each key: what its button shows, what the session is sent, and how a screen reader names it.
const SESSION_KEYS = [['Esc', 'Escape', 'Escape'], ['↑', 'Up', 'Up arrow'], ['↓', 'Down', 'Down arrow'], ['Tab', 'Tab', 'Tab'], ['⇧Tab', 'BTab', 'Shift Tab'], ['⌫', 'BSpace', 'Backspace'], ['^C', 'C-c', 'Control C'], ['Enter', 'Enter', 'Enter']];

const stepList = (steps, live) => h('ul', { class: `steps${live ? ' live' : ''}` }, steps.map((step) => h('li', { class: step.kind }, step.text)));

// How long a run has been going, as "42s" or "3m 05s".
function elapsed(since) {
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(since)) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

// The sign of life while Claude works: moving dots, what it is doing, and a clock that keeps counting.
// The thread is redrawn on every poll, so the animation is started partway through, in step with the
// clock, and carries on where it was instead of jumping back to the start.
function pulse(label, since, steps = 0, stop = null) {
  const clock = h('span', { class: 'clock', 'data-since': since }, elapsed(since));
  const doing = h('span', { class: 'doing' }, label);
  const count = h('span', {}, stepCount(steps));
  // Not a live region: the clock moves every second, and progress is announced where it matters.
  const el = h(
    'div',
    { class: 'pulse', style: `--at: -${Date.now() % 1400}ms` },
    h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
    doing,
    h('span', { class: 'meta' }, clock, count),
    stop && h('button', { class: 'small stop', type: 'button', 'aria-label': 'Stop what Claude is doing', onclick: (event) => ((event.currentTarget.disabled = true), stop()) }, 'Stop'),
  );
  // While the work goes on only the words change, so the Stop button keeps the keyboard.
  el.update = (nextLabel, nextSteps) => {
    if (doing.textContent !== nextLabel) doing.textContent = nextLabel;
    if (count.textContent !== stepCount(nextSteps)) count.textContent = stepCount(nextSteps);
  };
  return el;
}
const stepCount = (steps) => (steps ? ` · ${steps} ${steps === 1 ? 'step' : 'steps'}` : '');
// Who is speaking, as a heading only a screen reader meets, so a conversation can be read turn by turn.
const speaker = (who) => h('h2', { class: 'sr' }, who);
// A reply as plain words, for reading out.
const plain = (text) => String(text ?? '').replace(/```[\s\S]*?```/g, ' (code) ').replace(/[*_`#>|]+/g, '').replace(/\s+/g, ' ').trim();
setInterval(() => {
  for (const clock of document.querySelectorAll('.clock[data-since]')) clock.textContent = elapsed(clock.dataset.since);
}, 1000);

// `tools` is { rewind(run), changes(run) }; `next` is whether a later turn exists to rewind away from.
// `keep(key, build)` hands back what was drawn for the same key last time, so a turn that has not
// changed stays the very same elements on the page.
function runElements(run, index, runs, tools, keep) {
  const running = run.status === 'running';
  const failed = run.status === 'error';
  if (run.kind === 'prompt' || run.kind === 'plan') {
    // What was said to Claude while it worked is part of the conversation, not one of its steps.
    const all = run.activity ?? [];
    const steps = all.filter((step) => step.kind !== 'you' && step.kind !== 'ask');
    const said = all.filter((step) => step.kind === 'you');
    // Questions Claude put to the owner in this turn. They wait for an answer while this is the
    // last thing said in the conversation.
    const ask = all.findLast((step) => step.kind === 'ask') ?? null;
    const pending = !!ask && run.status === 'success' && tools.pending(run);
    // Before the first step Claude is reading and thinking; after that it is at work on the files.
    const waiting = run.kind === 'plan' || !steps.length ? 'Thinking' : 'Working';
    if (running) {
      const els = keep(`${run.id}:running:${said.length}`, () => {
        const beat = pulse(waiting, run.started_at, steps.length, tools.stop);
        return Object.assign([h('div', { class: 'bubble user' }, speaker('You said'), run.prompt), ...said.map((step) => h('div', { class: 'bubble user' }, speaker('You added'), step.text)), h('div', { class: 'bubble ai md' }, speaker('Claude is working'), beat)], { beat });
      });
      els.beat.update(waiting, steps.length);
      return els;
    }
    const before = runs.slice(0, index).findLast((entry) => entry.commit_id)?.commit_id;
    const later = runs.slice(index + 1).some((entry) => entry.commit_id && entry.commit_id !== run.commit_id);
    return keep(`${run.id}:${run.status}:${said.length}:${steps.length}:${(run.output ?? '').length}:${run.commit_id}:${before}:${later}:${pending}`, () => finishedTurn(run, steps, said, before, later, tools, ask, pending));
  }
  const label = RUN_LABEL[run.kind] ?? run.kind;
  if (running) return keep(`${run.id}:running`, () => [h('div', { class: 'note' }, pulse(label, run.started_at))]);
  // What the app uses on Cloudflare, and what was made there for it, stands out from the other
  // notes: it is the owner's account, and they are told of everything that touches it.
  if (run.kind === 'cloud' && !failed) return keep(`${run.id}:cloud`, () => [h('div', { class: 'note cloud' }, glyph('cloud'), h('span', {}, h('b', {}, 'Cloudflare'), ` ${run.output}`))]);
  return keep(`${run.id}:${run.status}:${(run.output ?? '').length}`, () => [h('div', { class: `note${failed ? ' bad' : ''}` }, failed ? `${label} failed: ${run.output}` : run.output)]);
}

function finishedTurn(run, steps, said, before, later, tools, ask, pending) {
  const failed = run.status === 'error';
  // A turn that ended on questions says so with the questions themselves, not with Claude's
  // line about waiting for them.
  const reply = ask && !failed ? steps.findLast((step) => step.kind === 'say')?.text ?? '' : run.output || (failed ? 'Something went wrong.' : 'Done.');
  if (ask && !failed) steps = steps.filter((step, at) => at !== steps.findLastIndex((entry) => entry.kind === 'say'));
  // While Claude works only the count of its steps climbs; afterwards they can be read under the reply.
  const work = steps.length ? h('details', {}, h('summary', {}, `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`), stepList(steps)) : null;
  // A turn that left the code somewhere new can be inspected, and returned to once later turns exist.
  const links = run.commit_id
    ? [
        before && run.commit_id !== before && h('button', { class: 'linkish', type: 'button', onclick: () => tools.changes(run) }, 'View changes'),
        later && h('button', { class: 'linkish', type: 'button', onclick: () => tools.rewind(run) }, 'Rewind to here'),
      ].filter(Boolean)
    : [];
  return [
    h('div', { class: 'bubble user' }, speaker('You said'), run.prompt),
    ...said.map((step) => h('div', { class: 'bubble user' }, speaker('You added'), step.text)),
    h('div', { class: `bubble ai md${failed ? ' bad' : ''}` }, speaker(failed ? 'Claude stopped with a problem' : ask ? 'Claude asked' : 'Claude said'), failed ? h('p', {}, reply) : reply ? markdown(reply) : null, ask && !pending ? askedList(ask.questions) : null, ask && pending && !reply ? h('p', {}, ask.questions.length === 1 ? 'One thing to settle:' : 'A few things to settle:') : null, work, links.length ? h('div', { class: 'turn-links' }, links) : null),
    pending ? questionCard(ask.questions, (answers) => tools.answer(run, answers)) : null,
  ].filter(Boolean);
}

export async function projectView(id, my) {
  const head = h('div', { class: 'stack' });
  const tabBar = h('div', {});
  const thread = h('div', { class: 'thread' });
  const panel = h('div', { class: 'stack' });
  const session = h('div', { class: 'stack', hidden: true });
  const history = h('pre', { class: 'history' });
  const screen = h('pre', { class: 'screen' });
  // Focusable, so it can be scrolled and read with the keyboard alone.
  const terminal = h('div', { class: 'term', role: 'region', 'aria-label': 'Live session screen', tabindex: '0' }, history, screen);
  const input = h('textarea', { name: 'prompt', rows: 2, 'aria-label': 'Message to Claude', 'aria-autocomplete': 'list', 'aria-controls': 'suggestions', 'aria-describedby': 'prompt-hint' });
  const hint = h('span', { id: 'prompt-hint', class: 'sr' }, 'Type a slash for commands, an at sign to point at a file of this project, or a percent sign to mention another project. Return sends; Command and Return starts a new line. On a touch keyboard Return starts a new line, and the Send button sends.');
  const send = h('button', { class: 'primary', type: 'submit', disabled: true, title: 'Send (Return)', 'aria-keyshortcuts': 'Enter' }, 'Send');
  // Files to show Claude with the next prompt: chosen with the button, dropped on the page or pasted.
  let files = [];
  const picker = h('input', { type: 'file', multiple: true, hidden: true });
  const attach = h('button', { class: 'attach', type: 'button', 'aria-label': 'Attach files', title: 'Attach images, videos or files', onclick: () => picker.click() }, '+');
  const attached = h('div', { class: 'attached', hidden: true });
  const drawAttached = () => {
    attached.hidden = !files.length;
    attached.replaceChildren(...files.map((file, at) => h('span', { class: 'chip' }, file.name, h('button', { class: 'linkish', type: 'button', 'aria-label': `Remove ${file.name}`, onclick: () => (files.splice(at, 1), drawAttached(), announce(`Removed ${file.name}`), input.focus()) }, '✕'))));
  };
  async function addFiles(list) {
    for (const file of list) {
      try {
        const next = await prepare(file);
        if (files.length + next.length > MAX_FILES) return toast(`Attach ${MAX_FILES} files at most (a video counts for ${VIDEO_FRAMES + 1})`);
        if ([...files, ...next].reduce((sum, each) => sum + sizeOf(each), 0) > MAX_TOTAL_BYTES) return toast(`${file.name} is too large to attach`);
        files.push(...next);
        drawAttached();
        announce(`Attached ${file.name}`);
      } catch {
        toast(`Could not read ${file.name}`);
      }
    }
  }
  picker.addEventListener('change', async () => {
    await addFiles([...picker.files]);
    picker.value = '';
  });
  input.addEventListener('paste', (event) => {
    const pasted = [...(event.clipboardData?.files ?? [])];
    if (!pasted.length) return;
    event.preventDefault();
    addFiles(pasted);
  });
  // Dropping files anywhere on the project attaches them. Set as properties, so each visit to a
  // project replaces the last one's handlers instead of piling up.
  const carriesFiles = (event) => dock.isConnected && [...(event.dataTransfer?.types ?? [])].includes('Files');
  view.ondragover = (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    dock.classList.add('dropping');
  };
  view.ondragleave = (event) => {
    if (!view.contains(event.relatedTarget)) dock.classList.remove('dropping');
  };
  view.ondrop = (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    dock.classList.remove('dropping');
    if (tab !== 'chat') showTab('chat');
    if (dock.classList.contains('asking')) openPrompt(false);
    addFiles([...event.dataTransfer.files]);
  };
  // Typing "/" at the start of a message offers Claude's slash commands, "@" anywhere offers this
  // project's files, and "%" the other projects, to point Claude at one. Arrows and Enter pick, as
  // does a tap.
  const menu = h('ul', { id: 'suggestions', class: 'suggest', role: 'listbox', 'aria-label': 'Suggestions', hidden: true });
  let offered = []; // [{ label, hint, insert }]
  let chosen = 0;
  let token = ''; // the part being typed that a pick replaces
  let commands = null;
  let fileList = null; // this project's files, while they are being offered
  // Commands a terminal answers with a screen of its own are answered here by flare0's.
  const NATIVE = {
    model: () => modelSheet(project, (said) => (toast(said), refresh().catch(() => {}))),
    effort: () => NATIVE.model(),
    clear: () => run('POST', '/conversations').then((ok) => ok && toast('Started a new chat')),
    new: () => NATIVE.clear(),
  };
  const native = (text) => {
    const name = text.match(/^\/([\w-]+)\s*$/)?.[1];
    if (!name || !NATIVE[name] || tab !== 'chat') return false;
    input.value = '';
    closeMenu();
    NATIVE[name]();
    return true;
  };
  // The list of files is asked for again the next time it is wanted, since Claude adds and removes them.
  const closeMenu = () => ((menu.hidden = true), (offered = []), (fileList = null), input.removeAttribute('aria-activedescendant'));
  const pick = (option) => {
    if (native(option.insert)) return;
    const caret = input.selectionStart;
    const start = caret - token.length;
    input.value = input.value.slice(0, start) + option.insert + input.value.slice(caret);
    input.selectionStart = input.selectionEnd = start + option.insert.length;
    closeMenu();
    input.focus();
  };
  const drawMenu = () => {
    menu.hidden = !offered.length;
    menu.replaceChildren(
      ...offered.map((option, at) => {
        const item = h('li', { id: `suggestion-${at}`, role: 'option', 'aria-selected': String(at === chosen), onclick: () => pick(option) }, h('span', { class: 'name' }, option.label), option.hint ? h('span', { class: 'muted' }, option.hint) : null);
        // Keeps the typing place (and a phone's keyboard) where it is while choosing.
        item.addEventListener('pointerdown', (event) => event.preventDefault());
        return item;
      }),
    );
    menu.children[chosen]?.scrollIntoView({ block: 'nearest' });
    // Tells a screen reader which suggestion the arrow keys are on, while typing stays in the box.
    if (offered.length) input.setAttribute('aria-activedescendant', `suggestion-${chosen}`);
    else input.removeAttribute('aria-activedescendant');
  };
  // Matches that begin with what was typed come first, then those that merely contain it.
  const ranked = (list, typed, words) => {
    const wanted = typed.toLowerCase();
    const scored = list.map((entry) => [entry, Math.min(...words(entry).map((word) => { const found = word.toLowerCase().indexOf(wanted); return found === -1 ? Infinity : found === 0 ? 0 : 1; }))]);
    return scored.filter(([, score]) => score !== Infinity).sort((x, y) => x[1] - y[1]).map(([entry]) => entry);
  };
  async function suggest() {
    const before = input.value.slice(0, input.selectionStart);
    const slash = tab === 'chat' && before.match(/^\/([\w:-]*)$/);
    const at = tab === 'chat' && before.match(/(?:^|\s)(@[\w.\/-]*)$/);
    const other = tab === 'chat' && before.match(/(?:^|\s)(%[\w-]*)$/);
    if (!slash && !at && !other) return closeMenu();
    let next;
    if (slash) {
      commands ??= api('GET', '/commands').catch(() => []);
      const names = await commands;
      next = ranked([...new Set(['model', 'effort', 'clear', ...names])], slash[1], (name) => [name, name.split(':').at(-1)]).map((name) => ({ label: `/${name}`, insert: `/${name} ` }));
      token = slash[0];
    } else if (at) {
      fileList ??= api('GET', `/projects/${id}/files`).catch(() => []);
      // A file is found by its name as well as by the folders it is in.
      next = ranked(await fileList, at[1].slice(1), (path) => [path, path.split('/').at(-1)]).map((path) => ({ label: path.split('/').at(-1), hint: path, insert: `@${path} ` }));
      token = at[1];
    } else {
      recent.projects ??= await api('GET', '/projects?sort=recent').catch(() => []);
      next = ranked(recent.projects.filter((entry) => entry.id !== id && entry.status === 'ready'), other[1].slice(1), (entry) => [entry.name, entry.slug, ...entry.name.split(/\s+/)]).map((entry) => ({ label: entry.name, hint: `%${entry.slug}`, insert: `%${entry.slug} ` }));
      token = other[1];
    }
    // The answer may arrive after more was typed; only the latest look is shown.
    if (before !== input.value.slice(0, input.selectionStart)) return;
    const wasOpen = offered.length > 0;
    offered = next.slice(0, 60);
    chosen = 0;
    drawMenu();
    // How to use the list is said once, when it opens; after that only how many are left.
    const many = `${offered.length} ${offered.length === 1 ? 'suggestion' : 'suggestions'}`;
    announce(!offered.length ? 'No suggestions' : wasOpen ? many : `${many}. Up and down arrows to choose, Enter to pick, Escape to dismiss.`);
  }
  input.addEventListener('input', suggest);
  input.addEventListener('blur', () => setTimeout(closeMenu, 150));
  input.addEventListener('keydown', (event) => {
    // With suggestions open, Return alone picks one. Otherwise it is the key that sends: see returnKey.
    const held = event.metaKey || event.ctrlKey;
    if (!offered.length || (event.key === 'Enter' && held)) return void returnKey(event, input, () => (closeMenu(), send.disabled || composer.requestSubmit()));
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') chosen = (chosen + (event.key === 'ArrowDown' ? 1 : offered.length - 1)) % offered.length;
    else if (event.key === 'Enter' || event.key === 'Tab') pick(offered[chosen]);
    else if (event.key === 'Escape') closeMenu();
    else return;
    event.preventDefault();
    if (offered.length) drawMenu();
  });
  // Set in the placeholder's own type and as wide as the box, to tell whether the longer placeholder fits.
  const ASK = 'What would you like to change?';
  const MORE = `${ASK} @tag files, /use commands, or % to reference other projects.`;
  const ruler = h('span', { class: 'ruler', 'aria-hidden': 'true' }, MORE);
  const composer = h('form', { class: 'composer', 'aria-label': 'Message to Claude' }, attach, picker, input, hint, ruler, send);
  // Dragged taller, or in a wider window, the box may have room for more of the placeholder.
  new ResizeObserver(() => project && (input.placeholder = placeholder())).observe(input);
  // Shown when the running app reports an error, with a way to hand it straight to Claude.
  const problem = h('div', { class: 'problem', hidden: true });
  const build = h('button', { class: 'primary big', type: 'button', hidden: true }, 'Build it');
  // Always in sight while chatting: which model is at work, how hard it thinks, and how full its
  // memory of this chat is. Tapping it changes the first two.
  const meter = h('button', { class: 'meter', type: 'button', onclick: () => NATIVE.model() });
  let metered = '';
  const drawMeter = () => {
    const { model, effort, percent, context } = working(project);
    const parts = [model, effort, context].filter(Boolean);
    if (parts.join() === metered) return;
    metered = parts.join();
    // `swap` leaves out what is not there, where the page's own way would write "null" in its place.
    swap(
      meter,
      h('span', {}, model),
      h('span', { class: 'sep', 'aria-hidden': 'true' }, '·'),
      h('span', {}, effort),
      context && h('span', { class: 'sep', 'aria-hidden': 'true' }, '·'),
      context && h('span', { class: percent >= 80 ? 'full' : '' }, context),
      percent != null && h('span', { class: `gauge${percent >= 80 ? ' full' : ''}`, 'aria-hidden': 'true' }, h('span', { style: `width:${Math.max(4, percent)}%` })),
    );
    meter.setAttribute('aria-label', `${parts.join(', ')}. Change the model or the effort.`);
  };
  // Beside it, for whoever wants it: the ways of working that are started on purpose, such as a
  // grilling or a review of the architecture, each explained before it starts.
  const ways = h(
    'button',
    {
      class: 'ways',
      type: 'button',
      onclick: () =>
        waysSheet({
          planning: project.phase === 'plan',
          typed: input.value.trim(),
          start: async (way, about) => {
            if (!(await run('POST', '/ways', { way: way.id, about }))) return false;
            // What was typed has gone with it.
            if (way.ask) input.value = '';
            showTab('chat');
            return true;
          },
        }),
    },
    'Ways to work',
  );
  const under = h('div', { class: 'under' }, meter, ways);
  // While Claude's questions wait for an answer the message box steps aside, so the questions
  // have the screen; this brings it back for whoever would rather say something else.
  let promptOpenFor = null; // the turn whose questions the message box was brought back over
  const lastTurn = () => project?.runs.findLast((entry) => entry.kind === 'prompt' || entry.kind === 'plan') ?? null;
  const openPrompt = (focus = true) => {
    promptOpenFor = lastTurn()?.id ?? null;
    drawDock();
    if (focus) input.focus();
  };
  const reopen = h('button', { class: 'linkish reopen', type: 'button', onclick: () => openPrompt() }, 'Open prompt');
  const dock = h('div', { class: 'dock' }, composerGrip(input), problem, build, attached, menu, composer, under, reopen);
  // The questions waiting for an answer, if there are any: only those are drawn as a form.
  const questions = () => (tab === 'chat' ? thread.querySelector('form.ask') : null);
  function drawDock() {
    dock.classList.toggle('asking', !!questions() && promptOpenFor !== lastTurn()?.id);
  }
  // Where the chat comes to rest: at the top of Claude's questions when they are what comes
  // next, so they are read from their beginning, and otherwise at the newest message.
  const rest = () => (questions() ? questions().scrollIntoView({ block: 'start' }) : scrollPage('end'));

  let headDrawn = ''; // what the header and the tabs last showed, so they are only redrawn on a change
  let tabsDrawn = '';
  let kept = new Map(); // the conversation as drawn, by what each part showed
  let heard = null; // each run's status when last looked at, to say aloud what changed since
  let tab = null; // 'chat' or 'live' (the two ways to build), 'host', 'code', 'vers', 'arch', 'safe' or 'cost'
  let project = null;
  let previewWaits = 0;
  let shown = ''; // the runs last drawn, to know when to scroll

  // Calls the API, then redraws. Failures surface as a toast instead of breaking the page.
  const run = async (method, path, body) => {
    try {
      await api(method, `/projects/${id}${path}`, body);
      nav.stopTimer();
      await refresh();
      return true;
    } catch (err) {
      toast(err.message);
      return false;
    }
  };

  const actions = {
    preview: async (on) => {
      if (!(await run(on ? 'POST' : 'DELETE', '/preview'))) return;
      await loadPanel();
      // Wrangler takes a few seconds to come up; look again so "Starting…" resolves.
      if (project.preview && !project.preview.ready) setTimeout(() => refresh().then(loadPanel).catch(() => {}), 4000);
    },
    // Claude's review of the architecture is a turn like any other, so it shows in the conversation.
    review: async () => (await run('POST', '/review')) && showTab('chat'),
    // Hands a security finding to Claude as the next prompt, and shows the conversation.
    fix: async (finding) => (await run('POST', '/prompts', { prompt: `Fix this security finding and tell me what you changed.\n\n${finding.title}: ${finding.detail}` })) && showTab('chat'),
    // With `strict` a failure is thrown, so the form that asked can show it beside the field.
    setDomain: async (domain, strict = false) => {
      if (!strict) return (await run('PUT', '/domain', { domain })) && loadPanel();
      await api('PUT', `/projects/${id}/domain`, { domain });
      await refresh();
      await loadPanel();
    },
    redeploy: async () => (await run('POST', '/deploy')) && showTab('chat'),
    // For a project brought in from another flare0: going live here, once what it needs is in place.
    goLiveHere: async () => (await run('POST', '/deploy', { arrived: true })) && showTab('chat'),
    relink: async (from, to) => {
      await api('PUT', `/projects/${id}/arrival`, { from, to });
      await refresh();
      await loadPanel();
    },
    // Going back to a saved version shows in the conversation, where its progress can be followed.
    revert: async (version) => (await run('POST', '/versions', { version })) && showTab('chat'),
  };

  async function loadPanel() {
    try {
      const insights = await api('GET', `/projects/${id}/insights`);
      if (!nav.isCurrent(my) || tab === 'chat' || tab === 'live') return;
      const draw = { host: hostingPanel, code: codePanel, vers: versionsPanel, arch: architecturePanel, safe: securityPanel, stat: analyticsPanel, cost: costsPanel }[tab];
      // The fourth thing a panel is given is its own data: the file list for Code, the numbers for Analytics.
      const files = tab === 'code' ? await api('GET', `/projects/${id}/files`) : tab === 'stat' ? await api('GET', `/projects/${id}/analytics`) : null;
      const versions = tab === 'vers' ? await api('GET', `/projects/${id}/versions`) : null;
      if (!nav.isCurrent(my) || !draw) return;
      panel.replaceChildren(...draw(project, insights, actions, files, versions));
    } catch (err) {
      panel.replaceChildren(h('p', { class: 'error' }, err.message));
    }
  }

  // The live session is built once and then only its screen changes, so the page never jumps while you use it.
  const startButton = h('button', { class: 'primary big', type: 'button', onclick: () => startSession() }, 'Start live session');
  // Terminal is always offered; when this server does not allow it, the tab says why and how to turn it on.
  const offNote = h('p', { class: 'waiting', hidden: true }, 'Live sessions are switched off on this server. Start flare0 with FLARE0_TERMINAL=1 to allow them from other devices.');
  const idleCard = h(
    'section',
    { class: 'card stack' },
    h('h2', {}, 'Live session'),
    h('p', { class: 'muted' }, 'The full Claude Code interface for this project, continuing the same conversation. It can run commands on this computer, so use it on a network you trust. Changes are saved when you end it.'),
    startButton,
    offNote,
  );
  const keyRow = h(
    'div',
    { class: 'keys', role: 'group', 'aria-label': 'Keys to press in the live session' },
    SESSION_KEYS.map(([label, name, spoken]) => h('button', { class: 'small', type: 'button', 'aria-label': `Press ${spoken}`, onclick: () => sessionCall('PUT', '', { key: name }) }, label)),
    h('button', { class: 'small danger', type: 'button', 'aria-label': 'End the live session', onclick: () => sessionCall('DELETE') }, 'End'),
  );
  const livePane = h('div', { class: 'stack', hidden: true }, terminal, keyRow);
  const takeOver = h('div', {});
  session.append(idleCard, livePane, takeOver);
  let seen = null; // fingerprint of the screen currently drawn
  let shownHistory = null;
  let watching = false;

  // How many characters fit at the terminal's font, so Claude Code lays itself out for this phone.
  function terminalSize() {
    const probe = h('span', {}, 'M'.repeat(20));
    screen.append(probe);
    const box = probe.getBoundingClientRect();
    probe.remove();
    return { cols: Math.floor((terminal.clientWidth - 16) / (box.width / 20)) || 54, rows: Math.max(12, Math.floor((terminal.clientHeight - 16) / box.height)) || 26 };
  }

  const atBottom = () => terminal.scrollTop + terminal.clientHeight >= terminal.scrollHeight - 24;

  function drawSession(state) {
    const wasOpen = project.liveSession.open;
    project.liveSession.open = state.open;
    idleCard.hidden = state.open;
    startButton.hidden = !project.liveSession.available;
    offNote.hidden = project.liveSession.available;
    livePane.hidden = !state.open;
    if (!state.open) seen = shownHistory = null;
    else {
      // Follow new output only if you were already at the bottom; scrolling up to read stays put.
      const follow = seen == null || atBottom();
      if (state.screen != null) screen.replaceChildren(...renderScreen(state.screen, state.cursor));
      if (state.history != null && state.history !== shownHistory) {
        history.replaceChildren(...renderScreen(state.history));
        history.hidden = !state.history;
        shownHistory = state.history;
      }
      seen = state.hash;
      if (follow) terminal.scrollTop = terminal.scrollHeight;
    }
    input.placeholder = placeholder();
    // Ending a session saves its changes in the background, so pick up the busy state.
    if (wasOpen && !state.open) refresh().catch(() => {});
  }

  async function sessionCall(method, query = '', body) {
    try {
      drawSession(await api(method, `/projects/${id}/session${query}`, body));
      return true;
    } catch (err) {
      toast(err.message);
      return false;
    }
  }

  async function startSession() {
    startButton.disabled = true;
    startButton.textContent = 'Starting…';
    // Shown first so the screen has its real size to measure.
    livePane.hidden = false;
    const size = terminalSize();
    livePane.hidden = true;
    const started = await sessionCall('POST', '', size);
    startButton.disabled = false;
    startButton.textContent = 'Start live session';
    if (started) watchSession();
    return started;
  }

  // Keeps the screen current while the Terminal tab is showing, and stops by itself when it is not.
  // Each request says which screen is already drawn, so an idle session costs almost nothing.
  // The scrolled-off history changes slowly, so it is asked for only now and then.
  async function watchSession() {
    if (watching) return;
    watching = true;
    try {
      for (let tick = 0; nav.isCurrent(my) && tab === 'live'; tick++) {
        const query = `?seen=${seen ?? ''}${tick % 20 === 0 ? '&history=1' : ''}`;
        if (!(await sessionCall('GET', query)) || !project.liveSession.open) break;
        await new Promise((done) => setTimeout(done, 250));
      }
    } finally {
      watching = false;
    }
  }

  // The longer invitation is shown where the box has room for all of it; a small box keeps to the question.
  function invite() {
    if (!input.clientWidth) return MORE;
    const box = getComputedStyle(input);
    ruler.style.width = `${input.clientWidth - parseFloat(box.paddingLeft) - parseFloat(box.paddingRight)}px`;
    return ruler.offsetHeight <= input.clientHeight - parseFloat(box.paddingTop) - parseFloat(box.paddingBottom) + 1 ? MORE : ASK;
  }
  const placeholder = () => (tab === 'live' ? 'Type to the live session…' : project.busy ? 'Add to what Claude is doing…' : project.phase === 'plan' ? 'Or say it in your own words…' : invite());

  function showTab(next) {
    // Leaving the terminal for the chat ends the live session, so what was said in it is saved
    // and joins the chat thread (drawSession refreshes the page once it has closed).
    if (tab === 'live' && next === 'chat' && project.liveSession.open) sessionCall('DELETE');
    tab = next;
    thread.hidden = tab !== 'chat';
    session.hidden = tab !== 'live';
    panel.hidden = tab === 'chat' || tab === 'live';
    // The message box belongs to Build; over the other tabs it would only cover what you came to read.
    dock.hidden = !panel.hidden;
    input.placeholder = placeholder();
    send.disabled = project.status !== 'ready' || (tab === 'live' && !project.liveSession.available);
    drawDock();
    if (tab === 'chat') rest();
    else if (tab === 'live') {
      scrollPage(0);
      startButton.hidden = !project.liveSession.available;
      offNote.hidden = project.liveSession.available;
      takeOver.replaceChildren(takeOverCard(project));
      if (project.liveSession.available) watchSession();
    } else {
      panel.replaceChildren(h('p', { class: 'empty' }, 'Reading the project…'));
      loadPanel();
      scrollPage(0);
    }
    renderHead();
  }

  // Where the app can be opened from this device: the local preview on your own network, its
  // public address through a tunnel, otherwise the deployed app.
  function previewUrl() {
    const local = /^(localhost|\[.*\]|[\d.]+)$/.test(location.hostname);
    const { preview } = project;
    return (preview?.ready && (local ? `http://${location.hostname}:${preview.port}` : preview.url)) || null;
  }
  const appUrl = () => previewUrl() || project.url || null;

  // The button in the header opens the live app once there is one, since that is what other
  // people see. Until then it opens the preview running on this machine.
  function viewLink() {
    const href = project.url || appUrl();
    if (href) return h('a', { class: 'button small primary', href, target: '_blank', rel: 'noopener', title: project.url ? 'Open the live app' : 'Open the preview' }, project.url ? 'View app ↗' : 'Preview ↗');
    return project.status === 'ready' && project.preview ? h('span', { class: 'chip work' }, 'Preview starting…') : null;
  }

  // On a wide screen the app runs beside the conversation, and reloads itself whenever Claude finishes a change.
  const frame = h('iframe', { title: 'The app', hidden: true });
  const frameNote = h('p', { class: 'empty' }, 'The preview is starting…');
  const frameAddress = h('span', { class: 'grow address', role: 'img', 'aria-label': 'Address shown in the preview' });
  const frameOpen = h('a', { class: 'button small', target: '_blank', rel: 'noopener' }, 'Open ↗');
  // A preview page answers when asked which page it is on and whether it can go back or forward;
  // until one has, the frame can only be loaded afresh from its first page.
  let linked = false;
  const ask = (what) => frame.contentWindow?.postMessage({ flare0: what }, '*');
  const reloadFrame = () => (linked ? ask('reload') : frame.src && (frame.src = frame.src));
  const goBack = h('button', { class: 'small', type: 'button', disabled: true, 'aria-label': 'Back in the preview', title: 'Back', onclick: () => ask('back') }, '‹');
  const goForward = h('button', { class: 'small', type: 'button', disabled: true, 'aria-label': 'Forward in the preview', title: 'Forward', onclick: () => ask('forward') }, '›');
  const unlink = () => {
    linked = false;
    goBack.disabled = goForward.disabled = true;
  };
  frame.addEventListener('load', () => (unlink(), ask('hello')));
  const onFrameMessage = (event) => {
    if (!frame.isConnected) return window.removeEventListener('message', onFrameMessage);
    if (event.source !== frame.contentWindow || event.data?.flare0 !== 'preview') return;
    linked = true;
    goBack.disabled = !event.data.back;
    goForward.disabled = !event.data.forward;
    if (typeof event.data.url === 'string') frameAddress.textContent = event.data.url.slice(0, 300);
  };
  window.addEventListener('message', onFrameMessage);
  // Try the app at a phone's or tablet's width without leaving the desk.
  const sizes = h(
    'div',
    { class: 'segmented sizes', role: 'group', 'aria-label': 'Preview size' },
    [['phone', 'Phone'], ['tablet', 'Tablet'], ['full', 'Full']].map(([value, label]) =>
      h('button', { type: 'button', 'aria-pressed': String(value === 'full'), onclick: (event) => {
        frame.dataset.size = value;
        for (const button of sizes.children) button.setAttribute('aria-pressed', String(button === event.currentTarget));
      } }, label),
    ),
  );
  // Two copies of the app can be looked at: the preview, running the code as it is now, and the
  // live one on the internet. Each says which version it is running.
  let which = 'preview';
  let asked = false; // whether the version numbers have been asked for a second time
  let whichDrawn = '';
  const whichTabs = h('div', { class: 'segmented which', role: 'group', 'aria-label': 'Which copy of the app' });
  function drawWhich() {
    if (which === 'live' && !project.url) which = 'preview';
    const numbers = project.versions ?? {};
    const key = JSON.stringify([which, numbers, !!project.url, project.busy]);
    if (key === whichDrawn) return;
    whichDrawn = key;
    const choice = (value, label, number, title, off) =>
      h('button', { type: 'button', disabled: off, title, 'aria-pressed': String(which === value), onclick: () => ((which = value), drawPreview()) }, label, number ? h('span', { class: 'v' }, `v${number}`) : null);
    whichTabs.replaceChildren(
      choice('preview', 'Preview', numbers.current, 'The code as it is now, running on this machine', false),
      choice('live', 'Live', numbers.live, project.url ? 'What everyone sees on the internet' : 'Not on the internet yet', !project.url),
    );
  }
  // Nothing goes on the internet by itself: when the code is ahead of the live app, or there is
  // no live app yet, this is the button that puts it there.
  const deployLabel = () => {
    const ready = project.status === 'ready' && project.phase === 'build' && project.connected.cloudflare && project.runs.some((entry) => entry.commit_id);
    if (!ready || (project.url && !project.undeployed)) return null;
    const number = project.versions?.current ? ` v${project.versions.current}` : '';
    return project.url ? `Deploy${number} to live` : `Go live${number ? ` with${number}` : ''}`;
  };
  const deployNow = h('button', { class: 'small primary', type: 'button', hidden: true, onclick: () => tools.deploy() });
  const previewPane = h('aside', { class: 'preview-pane', 'aria-label': 'Preview of the app' }, h('div', { class: 'row bar' }, whichTabs, deployNow, h('span', { class: 'grow' }), sizes), h('div', { class: 'row bar' }, goBack, goForward, h('button', { class: 'small', type: 'button', 'aria-label': 'Reload preview', title: 'Reload', onclick: reloadFrame }, '⟳'), frameAddress, frameOpen), h('div', { class: 'stage' }, frame), frameNote);
  const roomy = window.matchMedia('(min-width: 75rem)');
  let framed = null; // the address now in the frame
  let finished = null; // how many runs had finished when the frame last loaded

  // An app can forbid other sites from showing it in a frame. Its preview is made to allow it,
  // but the live app would show as nothing here, so it is asked, once for each version, and a
  // note takes the frame's place.
  const liveShown = new Map();
  function closedToFrames(url) {
    const key = `${url} ${project.versions?.live}`;
    if (!liveShown.has(key)) {
      liveShown.set(key, null);
      api('GET', `/projects/${id}/frame`).then(({ shown }) => (liveShown.set(key, shown), nav.isCurrent(my) && project && drawPreview()), () => {});
    }
    return liveShown.get(key) === false;
  }

  function drawPreview() {
    // The preview stays beside whichever tab is showing.
    view.classList.toggle('split', project.status === 'ready');
    if (project.status !== 'ready' || !roomy.matches) return;
    drawWhich();
    deployNow.hidden = !deployLabel();
    deployNow.disabled = project.busy;
    deployNow.textContent = deployLabel() ?? '';
    const url = which === 'live' ? project.url : previewUrl();
    // A secure page may not embed an insecure one; the browser would show nothing.
    const blocked = url && location.protocol === 'https:' && url.startsWith('http:');
    const done = project.runs.filter((entry) => entry.status !== 'running').length;
    const closed = !!url && which === 'live' && closedToFrames(url);
    frame.hidden = !url || blocked || closed;
    frameNote.hidden = !frame.hidden;
    frameNote.textContent = closed ? 'The live app does not let another site show it inside a page, which protects the people who use it. Use Open to see it.' : blocked ? 'The local preview cannot be shown inside a secure page. Use Open to see it.' : 'The preview is starting…';
    if (!linked || url !== framed) frameAddress.textContent = url ?? '';
    frameOpen.hidden = !url;
    if (url) frameOpen.href = url;
    if (!url || blocked || closed) return;
    if (url !== framed) unlink(), (frame.src = framed = url);
    else if (finished != null && done !== finished) reloadFrame();
    finished = done;
  }
  roomy.addEventListener('change', () => nav.isCurrent(my) && project && drawPreview());

  function renderHead() {
    const planning = project.phase === 'plan';
    const goHome = () => (location.hash = 'inbox');
    const waiting = [
      !project.repo_url && !project.connected.github && 'Connect GitHub to save this project',
      !project.url && !planning && !project.dev && !project.connected.cloudflare && 'Connect Cloudflare to put it online',
    ].filter(Boolean);
    const tabButton = (value, label) => h('button', { type: 'button', 'aria-pressed': String(tab === value), onclick: () => showTab(value) }, label);
    // Both rows are redrawn only when what they show has changed, and the keyboard stays on the
    // control it was on; otherwise a screen reader would lose its place every second Claude works.
    const link = viewLink();
    const headKey = JSON.stringify([project.name, project.status, project.error, project.busy, project.phase, project.url, project.undeployed, link?.href ?? link?.textContent, waiting]);
    if (headKey !== headDrawn) {
      headDrawn = headKey;
      swap(
        head,
        h(
          'div',
          { class: 'row' },
          h('a', { class: 'back', href: '#inbox', 'aria-label': 'Back to the inbox' }, '‹'),
          h('h1', { class: 'grow heading' }, h('button', { class: 'switch', type: 'button', 'aria-label': `${project.name}. Switch project`, onclick: () => switchSheet(id) }, h('span', { class: 'title' }, project.name), h('span', { class: 'caret', 'aria-hidden': 'true' }, '▾'))),
          link,
          statusChip(project),
        ),
        project.status === 'error' ? [h('p', { class: 'error', role: 'alert' }, project.error), h('button', { class: 'danger', type: 'button', onclick: () => deleteSheet(project, goHome) }, 'Delete project')] : [],
        waiting.map((text) => h('a', { class: 'waiting', href: '#settings-accounts' }, text, h('span', { 'aria-hidden': 'true' }, '›'))),
      );
    }
    // Build comes first. Inside it you work one of two ways: the regular chat, or the live terminal.
    const building = tab === 'chat' || tab === 'live';
    // A group opens on the view last used in it, or its first.
    const groupButton = (views, label) => {
      const inside = views.some(([value]) => value === tab);
      return h('button', { type: 'button', 'aria-pressed': String(inside), onclick: () => inside || showTab(lastIn.get(views) ?? views[0][0]) }, label);
    };
    for (const views of [CODE_VIEWS, HOST_VIEWS]) if (views.some(([value]) => value === tab)) lastIn.set(views, tab);
    const buildButton = h('button', { type: 'button', 'aria-pressed': String(building), onclick: () => building || showTab('chat') }, planning ? 'Plan' : 'Build');
    drawPreview();
    // The chat in use, by name, is also the way to the others: a new one, or an earlier one to return
    // to. Where there is a terminal too, it first leads back from there.
    const chatTitle = project.chat?.title ?? 'New chat';
    const terminal = project.liveSession.offered !== false;
    const chatsButton = h(
      'button',
      { class: 'chat-pick', type: 'button', 'aria-pressed': terminal ? String(tab === 'chat') : null, 'aria-haspopup': 'dialog', disabled: tab === 'chat' && (project.busy || project.liveSession.open), 'aria-label': `Chat: ${chatTitle}. Start a new chat or return to an earlier one`, title: 'Chats', onclick: () => (tab === 'chat' ? chatsSheet(id, () => refresh().then(() => showTab('chat')).catch(() => {})) : showTab('chat')) },
      h('span', { class: 'name' }, chatTitle),
      h('span', { class: 'drop', 'aria-hidden': 'true' }, '▾'),
    );
    const tabsKey = JSON.stringify([project.status, tab, planning, project.busy, project.liveSession.open, chatTitle]);
    if (tabsKey === tabsDrawn) return;
    tabsDrawn = tabsKey;
    swap(
      tabBar,
      project.status !== 'ready'
        ? []
        : [
            // Three places, each with its own short row of views underneath: making the app, its code, and where it runs.
            h('div', { class: 'segmented wide tabs', role: 'group', 'aria-label': 'View' }, buildButton, groupButton(CODE_VIEWS, 'Code'), groupButton(HOST_VIEWS, 'Hosting')),
            ...[[CODE_VIEWS, 'Code views'], [HOST_VIEWS, 'Hosting views']].filter(([views]) => views.some(([value]) => value === tab)).map(([views, label]) => h('div', { class: 'segmented wide mode', role: 'group', 'aria-label': label }, views.map(([value, name]) => tabButton(value, name)))),
            ...(building ? [h('div', { class: 'segmented wide mode', role: 'group', 'aria-label': 'How to build' }, chatsButton, terminal ? tabButton('live', 'Terminal') : null)] : []),
          ],
    );
  }

  async function refresh() {
    const latest = await api('GET', `/projects/${id}`);
    if (!nav.isCurrent(my)) return;
    recent.project.set(id, latest);
    apply(latest, true);
  }

  // Draws the project as given. `fresh` is false for the remembered copy shown while the real one loads.
  function apply(latest, fresh) {
    // The Terminal tab tracks whether a session is open more closely than this poll does.
    if (project && tab === 'live') latest.liveSession.open = project.liveSession.open;
    project = latest;
    setTitle(project.name);
    // Looking at a project is what clears it from the Inbox's Done list.
    if (!document.hidden) markSeen(id);
    const ready = project.status === 'ready';
    const planning = project.phase === 'plan';

    // A project opens on its conversation, ready for the next prompt.
    if (!tab && ready) showTab('chat');
    else renderHead();
    panel.hidden = tab === 'chat' || tab === 'live' || !tab;

    // Messages sent while Claude was working wait at the end of the thread, and can be taken back.
    // Each part of the conversation is drawn once and then left alone until it changes.
    const next = new Map();
    const keep = (key, build) => {
      const made = kept.get(key) ?? build();
      next.set(key, made);
      return made;
    };
    const waiting = (project.queued ?? []).map((entry) =>
      keep(`queued:${entry.id}`, () => h('div', { class: 'bubble user queued' }, h('span', { class: 'queued-note' }, 'Queued', h('button', { class: 'linkish', type: 'button', 'aria-label': 'Remove this queued message', onclick: () => run('DELETE', `/queue?id=${entry.id}`) }, '✕')), entry.prompt)),
    );
    // Under the conversation, so it is at hand on a phone, where there is no preview beside it.
    // While Claude's questions wait, Build sits under them in the page instead of floating over
    // it, where a thumb on its way to an answer could press it by mistake.
    const asked = lastTurn();
    const quizzed = planning && !!asked && asked.status === 'success' && (asked.activity ?? []).some((step) => step.kind === 'ask') && tools.pending(asked);
    const buildOffer = quizzed ? keep('build-offer', () => h('div', { class: 'offer' }, h('span', { class: 'muted' }, 'Ready before the questions are done? Claude takes its recommended answers for the rest.'), h('button', { class: 'small primary', type: 'button', onclick: startBuild }, 'Build it'))) : null;
    const offer = deployLabel() && !project.busy ? keep(`offer:${deployLabel()}:${!!project.url}`, () => h('div', { class: 'offer' }, h('span', { class: 'muted' }, project.url ? 'The live app is behind these changes.' : 'Not on the internet yet.'), h('button', { class: 'small primary', type: 'button', onclick: () => tools.deploy() }, deployLabel()))) : null;
    // A project whose folder has gone can do nothing until it is put back, so that is all that is offered.
    const lost = project.folder ? keep(`lost:${JSON.stringify(project.folder)}:${project.busy}`, () => lostCard(project, (how, path) => run('POST', '/folder', { how, path }))) : null;
    dock.classList.toggle('lost', !!lost);
    swap(thread, project.runs.flatMap((entry, index, runs) => runElements(entry, index, runs, tools, keep)), lost ? [] : [buildOffer, waiting, offer], lost);
    kept = next;
    if (fresh) sayChanges();
    drawProblem();
    const drawn = (deployLabel() ?? '') + (project.folder?.lost ?? '') + project.runs.map((entry) => entry.id + entry.status + (entry.activity ?? []).filter((step) => step.kind === 'you').length).join() + (project.queued ?? []).map((entry) => entry.id).join();
    drawDock();
    if (drawn !== shown && tab === 'chat') {
      rest();
      // Once more when the page has settled: the header's room and the bar's height are only
      // measured after this drawing, and would leave the newest message partly under the bar.
      requestAnimationFrame(() => requestAnimationFrame(() => nav.isCurrent(my) && tab === 'chat' && rest()));
    }
    shown = drawn;

    send.disabled = !ready || (tab === 'live' && !project.liveSession.available);
    build.hidden = !planning || quizzed || !!lost;
    build.disabled = project.busy;
    input.placeholder = placeholder();
    drawMeter();

    // A preview takes a few seconds to come up; keep looking until its link can be shown.
    if (!fresh) return;
    const previewComing = ready && !viewLink()?.href && previewWaits++ < 20;
    if (project.busy) nav.later(() => refresh().catch((err) => toast(err.message)), 1000);
    else if (previewComing) nav.later(() => refresh().catch(() => {}), 2000);
    // Version numbers are counted on first asking, so one more look fetches them.
    else if (project.status === 'ready' && project.versions?.current == null && !asked) (asked = true), nav.later(() => refresh().catch(() => {}), 1200);
  }

  // Confirms first: rewinding changes the code, though it is saved as a new change and can be undone the same way.
  const tools = {
    // Whether a turn's questions are still waiting: nothing has been said since, and nothing is about to be.
    pending: (entry) => !project.busy && !(project.queued ?? []).length && project.runs.findLast((other) => other.kind === 'prompt' || other.kind === 'plan')?.id === entry.id,
    answer: (entry, answers) => run('POST', '/answers', { run: entry.id, answers }),
    stop: () => run('POST', '/stop'),
    deploy: () => run('POST', '/deploy'),
    changes: (entry) => changesSheet(id, entry),
    rewind: (entry) =>
      openSheet(
        h(
          'div',
          { class: 'stack' },
          h('h2', {}, 'Rewind the code to here?'),
          h('p', { class: 'muted' }, `The files go back to how they were after “${(entry.prompt ?? '').split('\n')[0].slice(0, 80)}”. Nothing is deleted from history, so you can rewind forward again. The conversation stays as it is.`),
          h('button', { class: 'primary big', onclick: async () => (sheet.close(), (await run('POST', '/rewind', { run: entry.id })) && showTab('chat')) }, 'Rewind'),
          h('button', { autofocus: true, onclick: () => sheet.close() }, 'Cancel'),
        ),
      ),
  };

  // Says aloud what has happened since the last look: Claude starting, replying or stopping, and
  // the steps flare0 takes around it. Nothing is said on first opening the project.
  function sayChanges() {
    const now = new Map(project.runs.map((entry) => [entry.id, entry.status]));
    const news = [];
    if (heard) {
      for (const entry of project.runs) {
        if (heard.get(entry.id) === entry.status) continue;
        const talk = entry.kind === 'prompt' || entry.kind === 'plan';
        const label = RUN_LABEL[entry.kind] ?? entry.kind;
        if (entry.status === 'running') news.push(talk ? 'Claude is working.' : `${label}.`);
        else if (talk && entry.status !== 'error' && (entry.activity ?? []).some((step) => step.kind === 'ask')) news.push(`Claude has ${(entry.activity.findLast((step) => step.kind === 'ask').questions.length === 1 ? 'a question' : 'questions')} for you: ${plain(entry.activity.findLast((step) => step.kind === 'ask').text).slice(0, 300)}`);
        else if (talk) news.push(`${entry.status === 'error' ? 'Claude stopped with a problem' : 'Claude replied'}: ${plain(entry.output).slice(0, 300) || 'Done.'}`);
        else news.push(entry.status === 'error' ? `${label} failed: ${plain(entry.output).slice(0, 200)}` : plain(entry.output).slice(0, 200));
      }
    }
    heard = now;
    if (news.length) announce(news.filter(Boolean).join(' '));
  }

  let problemDrawn = null;
  function drawProblem() {
    const text = tab === 'chat' && !project.busy ? project.preview?.problem : null;
    problem.hidden = !text;
    if (!text) return (problemDrawn = null);
    if (text === problemDrawn) return;
    problemDrawn = text;
    announce(`The app reported an error: ${text.split('\n')[0].slice(0, 140)}`);
    const dismiss = () => api('PUT', `/projects/${id}/preview`).then(refresh).catch(() => {});
    const fix = async () => (await run('POST', '/prompts', { prompt: `The running app reported this error. Find the cause and fix it.\n\n${text}` })) && showTab('chat');
    problem.replaceChildren(
      h('div', { class: 'grow' }, h('b', {}, 'The app reported an error'), h('p', { class: 'muted' }, text.split('\n')[0].slice(0, 140))),
      h('button', { class: 'small primary', type: 'button', onclick: fix }, 'Fix it'),
      h('button', { class: 'small', type: 'button', 'aria-label': 'Dismiss the error', onclick: dismiss }, '✕'),
    );
  }

  async function startBuild() {
    if (await run('POST', '/build')) showTab('chat');
  }
  build.addEventListener('click', startBuild);
  composer.addEventListener('submit', async (event) => {
    event.preventDefault();
    // Files sent with nothing typed still need a question to go with them.
    const prompt = input.value.trim() || (files.length && tab !== 'live' ? 'Look at what I attached and tell me what you see.' : '');
    if (!prompt && tab === 'live' && project.liveSession.open) return sessionCall('PUT', '', { key: 'Enter' });
    if (!prompt) return;
    if (!files.length && native(prompt)) return;
    // On the Terminal tab the prompt box types into the live session, starting one if needed.
    if (tab === 'live') {
      if (!project.liveSession.open && !(await startSession())) return;
      input.value = '';
      await sessionCall('PUT', '', { text: prompt, key: 'Enter' });
      return watchSession();
    }
    send.disabled = true;
    if (await run('POST', '/prompts', files.length ? { prompt, files } : { prompt })) {
      input.value = '';
      files = [];
      drawAttached();
      showTab('chat');
    } else send.disabled = false;
  });

  view.classList.remove('split', 'home');
  const topbar = h('div', { class: 'topbar' }, head, tabBar);
  view.replaceChildren(topbar, thread, panel, session, dock, previewPane);
  // On a phone the header is pinned to the screen, so the page is told how much room to leave under it.
  const roomFor = new ResizeObserver(() => topbar.isConnected ? view.style.setProperty('--bar', `${topbar.offsetHeight}px`) : (roomFor.disconnect(), view.style.removeProperty('--bar')));
  roomFor.observe(topbar);
  // Opens at once: on the copy from the last visit if there was one, otherwise on its name alone.
  const remembered = recent.project.get(id);
  const listed = recent.projects?.find((entry) => entry.id === id);
  if (remembered) apply(remembered, false);
  else head.replaceChildren(h('div', { class: 'row' }, h('a', { class: 'back', href: '#inbox', 'aria-label': 'Back to the inbox' }, '‹'), h('h1', { class: 'grow heading' }, h('span', { class: 'title' }, listed?.name ?? ''))));
  await refresh();
}
