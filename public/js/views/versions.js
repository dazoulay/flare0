// Every saved version of the code, newest first, with a way back to any of them.

import { h, openSheet, sheet } from '../dom.js';
import { ago } from '../format.js';

function confirmRevert(version, actions) {
  openSheet(
    h(
      'div',
      { class: 'stack' },
      h('h2', {}, 'Go back to this version?'),
      h('p', { class: 'muted' }, `The files go back to how they were at “${version.title}”. Nothing is deleted: this is saved as a new version on top, so you can come back to today's.`),
      h('button', { class: 'primary big', type: 'button', onclick: () => (sheet.close(), actions.revert(version.id)) }, 'Go back to it'),
      h('button', { type: 'button', autofocus: true, onclick: () => sheet.close() }, 'Cancel'),
    ),
  );
}

export function versionsPanel(project, _insights, actions, _files, versions = []) {
  const row = (version) =>
    h(
      'li',
      { class: 'version' },
      h(
        'div',
        { class: 'grow' },
        h('div', { class: 'name' }, version.number ? h('span', { class: 'v' }, h('span', { class: 'sr' }, 'Version '), h('span', { 'aria-hidden': 'true' }, 'v'), String(version.number), h('span', { class: 'sr' }, ': ')) : null, version.title),
        h('div', { class: 'marks' }, h('span', { class: 'muted' }, ago(version.at)), version.current ? h('span', { class: 'chip work' }, 'In use') : null, version.live ? h('span', { class: 'chip ok' }, 'Live') : null, version.onGithub ? h('span', { class: 'chip' }, 'On GitHub') : null),
      ),
      version.current ? null : h('button', { class: 'small', type: 'button', disabled: project.busy, 'aria-label': `Go back to ${version.number ? `version ${version.number}, ` : ''}${version.title}`, onclick: () => confirmRevert(version, actions) }, 'Go back'),
    );
  return [
    h(
      'section',
      { class: 'card stack' },
      h('h2', {}, 'Versions'),
      h('p', { class: 'muted' }, 'Each change Claude makes is saved as a version. Going back to one puts the files back as they were then, and updates GitHub and the live app the same way any change does.'),
      versions.length ? h('ul', { class: 'versions' }, versions.map(row)) : h('p', { class: 'muted' }, 'No versions yet.'),
    ),
  ];
}
