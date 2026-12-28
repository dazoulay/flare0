import { api } from '../api.js';
import { h, toast } from '../dom.js';

// Shown at the end of the chat while a project's folder is missing from the computer, or is
// there without its saved versions. Nothing else can be done with the project until then, so
// this card takes the place of the message box. `mend(how, path)` asks flare0 to put it back.
export function lostCard(project, mend) {
  const { lost, github, signedIn, find } = project.folder;
  const gone = lost === 'gone';
  const busy = project.busy;
  const button = (label, how, main) => h('button', { class: main ? 'primary' : '', type: 'button', disabled: busy, onclick: () => mend(how) }, label);
  // Fetching what GitHub has is the way back that loses nothing, so it comes first when it can be done.
  const fromGithub = github && signedIn;
  const point = h('button', { type: 'button', disabled: busy }, 'I moved it. Show flare0 where');
  point.addEventListener('click', async () => {
    point.disabled = true;
    try {
      // The Mac's own folder chooser, on the Mac's screen.
      const { path } = await api('POST', '/folder/choose', { for: 'project' });
      if (path) await mend('find', path);
    } catch (err) {
      toast(err.message);
    }
    point.disabled = false;
  });
  return h(
    'section',
    { class: 'card stack lost', role: 'alert' },
    h('h2', {}, gone ? 'This project’s folder is missing' : 'This project’s folder has lost its saved versions'),
    h('p', {}, gone ? 'flare0 looked where it keeps this project on this computer and the folder is not there. It may have been moved, renamed or deleted.' : 'The folder is there, but the saved versions flare0 keeps inside it are gone, so nothing new can be saved or built.'),
    h('p', { class: 'path' }, project.dir),
    h('p', { class: 'muted' }, github ? 'Your conversation is safe, and so is the code: a copy is saved on GitHub.' : 'Your conversation is safe. The code was not saved to GitHub yet, so it starts again from the starter project and Claude builds on from what you agreed here.'),
    github && !signedIn ? h('a', { class: 'waiting', href: '#settings-accounts' }, 'Connect GitHub to bring the code back', h('span', { 'aria-hidden': 'true' }, '›')) : null,
    h(
      'div',
      { class: 'choices' },
      fromGithub ? button('Bring it back from GitHub', 'github', true) : null,
      find ? point : null,
      button(github ? 'Start again from the starter instead' : 'Start again from the starter', 'fresh', !github),
    ),
    h('p', { class: 'muted foot' }, busy ? 'Putting the folder back…' : 'Whichever you choose, files found in the folder are left as they are.'),
  );
}
