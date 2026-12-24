import { h, toast } from '../dom.js';

// A command to run on the computer itself, with a button to copy it.
function command(label, text) {
  const field = h('input', { type: 'text', name: 'command', readOnly: true, value: text, 'aria-label': label });
  const copy = h('button', { class: 'small', type: 'button' }, 'Copy');
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied');
    } catch {
      // No clipboard access on plain http: select it so it can be copied by hand.
      field.select();
    }
  });
  return h('div', { class: 'field' }, h('span', { class: 'kind' }, label), h('div', { class: 'row' }, field, copy));
}

// How to carry on the same conversation from a terminal on the computer running flare0.
export function takeOverCard(project) {
  const resume = project.claude_session_id ? ` --resume ${project.claude_session_id}` : '';
  return h(
    'section',
    { class: 'card stack' },
    h('h2', {}, 'Continue on the computer'),
    h('p', { class: 'muted' }, 'Run this in a terminal on the machine running flare0 to carry on the same conversation in Claude Code. Your next prompt here saves whatever you changed.'),
    command('Open the conversation', `cd "${project.dir}" && claude${resume}`),
    project.liveSession.open && command('Join the live session', project.liveSession.attach),
  );
}
