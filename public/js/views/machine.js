// How flare0 sits on the computer it runs on: opening when the computer starts, keeping it awake,
// and the folder new projects are made in. Asked at the end of the Mac app's welcome, and changed
// in Settings.

import { api } from '../api.js';
import { h, toast } from '../dom.js';

// Each is asked for apart from the rest: a copy that cannot do one simply does not offer it.
export async function loadMachine() {
  const ask = (path) => api('GET', path).catch(() => null);
  const [folder, autostart, awake] = await Promise.all([ask('/folder'), ask('/autostart'), ask('/awake')]);
  return { folder, autostart: autostart?.available ? autostart : null, awake: awake?.available ? awake : null };
}

// A path the way people say it: "~/Desktop/flare0".
const short = (path, home) => (home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path);

// The folder, as a field to type in with the Mac's own chooser beside it where there is one.
export function folderField(folder, { fresh = false } = {}) {
  // Until a folder has been chosen, the one proposed is what the field starts with.
  const input = h('input', { type: 'text', name: 'folder', value: short(fresh && !folder.chosen ? folder.suggested : folder.path, folder.home), autocomplete: 'off', autocapitalize: 'off', spellcheck: false, 'aria-label': 'Projects folder' });
  const choose = h('button', { type: 'button' }, 'Choose…');
  choose.addEventListener('click', async () => {
    choose.disabled = true;
    try {
      const { path } = await api('POST', '/folder/choose');
      if (path) input.value = short(path, folder.home);
    } catch (err) {
      toast(err.message);
    }
    choose.disabled = false;
  });
  return { input, row: h('div', { class: 'folder-row' }, input, folder.choose ? choose : null) };
}

export const AUTOSTART = { app: ['Open flare0 when this Mac starts', 'It waits in the menu bar without opening a window, so your apps and your phone can always reach it.'], cli: ['Start when this computer starts', 'Runs flare0 when you sign in to the computer it is installed on, with the settings it was started with.'] };
export const AWAKE = ['Keep this Mac awake', 'While it is plugged in, so a build is never cut short and your phone always gets an answer. Closing the lid still puts it to sleep.'];

const choice = (box, [title, note]) => h('label', { class: 'choice' }, box, h('span', {}, title, h('small', {}, note)));

// The Settings card: each switch applies as it is flipped, and the folder has its own Save.
export function machineCard(machine) {
  const { folder, autostart, awake } = machine;
  if (!folder && !autostart && !awake) return null;
  const flip = (path, on, said) => {
    const box = h('input', { type: 'checkbox', checked: on });
    box.addEventListener('change', async () => {
      box.disabled = true;
      try {
        box.checked = (await api('PUT', path, { on: box.checked })).on;
        toast(said[box.checked ? 0 : 1]);
      } catch (err) {
        box.checked = !box.checked;
        toast(err.message);
      }
      box.disabled = false;
    });
    return box;
  };
  const parts = [h('h2', {}, awake ? 'This Mac' : 'This computer')];
  if (autostart) parts.push(choice(flip('/autostart', autostart.on, ['flare0 will open when this computer starts', 'flare0 will no longer open by itself']), awake ? AUTOSTART.app : AUTOSTART.cli));
  if (awake) parts.push(choice(flip('/awake', awake.on, ['flare0 keeps this Mac awake while it is plugged in', 'This Mac goes to sleep as usual']), AWAKE));
  if (folder) {
    const field = folderField(folder);
    const error = h('p', { class: 'error', role: 'alert' });
    const save = h('button', { type: 'submit' }, 'Save');
    const form = h('form', { class: 'stack' }, h('h3', {}, 'Projects folder'), h('p', { class: 'muted' }, 'New projects are made here, each in a folder of its own. The ones you already have stay where they are.'), field.row, error, h('div', { class: 'row' }, save));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      error.textContent = '';
      save.disabled = true;
      try {
        const saved = await api('PUT', '/folder', { path: field.input.value });
        field.input.value = short(saved.path, saved.home);
        toast('New projects will be made there');
      } catch (err) {
        error.textContent = err.message;
      }
      save.disabled = false;
    });
    parts.push(form);
  }
  return h('section', { class: 'card stack' }, parts);
}

// The same choices as one screen with one button, for the end of the welcome. Both switches
// start on. `saved` is called once everything that could be saved has been.
export function machineForm(machine, saved) {
  const { folder, autostart, awake } = machine;
  const field = folder ? folderField(folder, { fresh: true }) : null;
  const atLogin = autostart ? h('input', { type: 'checkbox', checked: true }) : null;
  const stayAwake = awake ? h('input', { type: 'checkbox', checked: true }) : null;
  const error = h('p', { class: 'error', role: 'alert' });
  const go = h('button', { class: 'primary big', type: 'submit' }, 'Continue');
  const form = h(
    'form',
    { class: 'stack' },
    field ? h('section', { class: 'card stack' }, h('h2', {}, 'Where your projects are kept'), h('p', { class: 'muted' }, 'Each app you make gets a folder of its own inside this one, holding all of its code.'), field.row) : null,
    atLogin ? choice(atLogin, AUTOSTART.app) : null,
    stayAwake ? choice(stayAwake, AWAKE) : null,
    error,
    go,
  );
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.textContent = '';
    go.disabled = true;
    try {
      // The folder is the one that must be right: without it there is nowhere to build.
      if (field) await api('PUT', '/folder', { path: field.input.value });
      if (stayAwake) await api('PUT', '/awake', { on: stayAwake.checked });
      // macOS can refuse this one, for a copy of flare0 that is not in Applications. That is no
      // reason to hold up the welcome: the switch is in Settings to try again.
      if (atLogin) await api('PUT', '/autostart', { on: atLogin.checked }).catch(() => atLogin.checked && toast('flare0 could not set itself to open when this Mac starts. You can switch that on later in Settings.'));
      saved();
    } catch (err) {
      error.textContent = err.message;
      go.disabled = false;
    }
  });
  return form;
}

// Notifications shown by the Mac itself, in the Mac app: a switch, a test, and what to do when
// macOS is not letting flare0 show them. `alive` says whether Settings is still the screen shown.
export function macNoticesCard(alive = () => true) {
  const card = h('section', { class: 'card stack' });
  let looks = 0;
  async function draw() {
    const state = await api('GET', '/mac-notices').catch(() => null);
    if (!alive()) return;
    if (!state?.available) return card.replaceChildren(h('div', { class: 'row' }, h('h2', {}, 'On this Mac'), h('span', { class: 'muted' }, 'Not available')), h('p', { class: 'muted' }, 'This copy of flare0 cannot show notifications on the Mac.'));
    const act = (work, done) => async (event) => {
      event.target.disabled = true;
      try {
        await work();
        if (done) toast(done);
      } catch (err) {
        toast(err.message);
      }
      draw();
    };
    const blocked = state.on && state.allowed === 'no';
    card.replaceChildren(
      ...[
        h('div', { class: 'row' }, h('h2', {}, 'On this Mac'), h('span', { class: 'muted' }, blocked ? 'Blocked by macOS' : state.on ? 'On' : 'Off')),
        h('p', { class: 'muted' }, 'Get a notification on this Mac when Claude asks a question, finishes, or stops with a problem, while you are doing something else. Click it to open the project.'),
        blocked ? h('p', { class: 'error', role: 'alert' }, 'macOS is not letting flare0 show notifications. In System Settings, choose Notifications, then flare0, and switch on Allow notifications.') : null,
        state.on && state.allowed === 'ask' ? h('p', { class: 'muted' }, 'macOS is asking whether flare0 may show notifications. Choose Allow.') : null,
        h(
          'div',
          { class: 'actions' },
          !state.on ? h('button', { class: 'primary', type: 'button', onclick: act(() => ((looks = 0), api('PUT', '/mac-notices', { on: true }))) }, 'Turn on') : null,
          blocked ? h('button', { class: 'primary', type: 'button', onclick: act(() => api('POST', '/mac-notices/settings')) }, 'Open System Settings') : null,
          state.on && state.allowed === 'yes' ? h('button', { type: 'button', onclick: act(() => api('POST', '/mac-notices/test'), 'Test sent') }, 'Send a test') : null,
          state.on ? h('button', { type: 'button', onclick: act(() => api('PUT', '/mac-notices', { on: false })) }, 'Turn off') : null,
        ),
      ].filter(Boolean),
    );
    // The answer to macOS's question, or a change made in System Settings, shows without a reload.
    if (state.on && state.allowed !== 'yes' && looks++ < 40) setTimeout(() => alive() && draw(), 1500);
  }
  draw();
  return card;
}
