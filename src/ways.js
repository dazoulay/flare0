// Ways to work with Claude that the owner starts by name, from the button beside the message box:
// Matt Pocock's skills that are started on purpose, and flare0's own review of the architecture.
// Each is said in plain words, since the person choosing is not a programmer.
//
// `skill` is the skill a way starts, by the name its folder has. `ask` is the question put to the
// owner before it starts, and `needs` whether it can start without an answer.

import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

export const WAYS = [
  {
    id: 'grill',
    skill: 'grill-with-docs',
    title: 'Grill me',
    does: 'Claude asks you about an idea, a few questions at a time, until nothing about it is vague.',
    more: 'Good before building anything that matters. Claude writes down the words and the decisions you agree on, and builds nothing until you say so.',
    ask: 'What is the idea, or the change?',
    needs: true,
  },
  {
    id: 'wayfinder',
    skill: 'wayfinder',
    title: 'Wayfinder',
    does: 'For something too big for one chat. Claude maps the decisions between here and your goal, and you settle them one at a time.',
    more: 'The first time, Claude pins down where you want to end up and keeps a map of the open decisions with the project. Start it again later, in a new chat, to settle the next one. It plans the way; it does not build.',
    ask: 'Where do you want to get to? Leave this empty to carry on with a map you already have.',
    needs: false,
  },
  {
    id: 'prototype',
    skill: 'prototype',
    title: 'Try it first',
    does: 'Claude makes a rough, throwaway version you can click through, to settle a question before building it properly.',
    more: 'For “what should this look like?” or “does this way of working feel right?”. The rough version opens in the preview, and goes again once you have decided.',
    ask: 'What do you want to try out?',
    needs: true,
  },
  {
    id: 'research',
    skill: 'research',
    title: 'Research',
    does: 'Claude reads trusted sources about a question and writes down what it found, with links.',
    more: 'For facts a decision hangs on: how another service works, what a rule says, what the options are. What it finds is kept with the project, so later chats can use it.',
    ask: 'What should Claude find out?',
    needs: true,
  },
  {
    id: 'spec',
    skill: 'to-spec',
    title: 'Write the plan down',
    does: 'Turns what you have agreed in this chat into one written plan, kept with the project.',
    more: 'No more questions: Claude writes up the problem, the solution and what was decided, from the conversation so far. A good next step after a grilling.',
    ask: 'Anything to add? You can leave this empty.',
    needs: false,
  },
  {
    id: 'tickets',
    skill: 'to-tickets',
    title: 'Break it into steps',
    does: 'Splits a plan into small pieces that can be built and checked one at a time.',
    more: 'Claude proposes the steps and their order, asks whether their size feels right, and keeps them with the project. Afterwards, ask Claude to build them one by one.',
    ask: 'Which plan? Leave this empty to use what was said in this chat.',
    needs: false,
  },
  {
    id: 'bug',
    skill: 'diagnosing-bugs',
    title: 'Find a bug',
    does: 'Something is broken or slow? Claude tracks down the cause step by step, instead of guessing.',
    more: 'Say what goes wrong and what you expected. Claude narrows it down, fixes the cause and tells you what it was.',
    ask: 'What goes wrong, and what did you expect instead?',
    needs: true,
  },
  {
    id: 'review',
    title: 'Architecture review',
    does: 'Claude looks at how the code is put together and shows, on one page, what would make it easier to change.',
    more: 'You get a page of suggestions, each with a before and an after, under Code, Architecture. Claude then asks which one to take further. Nothing changes until you choose.',
  },
  {
    id: 'questionnaire',
    skill: 'to-questionnaire',
    title: 'Questions for someone else',
    does: 'Need answers from another person? Claude writes a list of questions you can send them.',
    more: 'Claude first asks who it is for and what you need back, then writes the questions as a document kept with the project.',
    ask: 'What do you need to find out, and from whom? You can leave this empty.',
    needs: false,
  },
  {
    id: 'again',
    skill: 'wait-what',
    title: 'Say that again',
    does: 'Lost? Claude explains its last message again, in plain words.',
    more: 'Nothing is changed. Claude goes back over where things stand, with a little context and without the jargon.',
  },
];

// The skills in a folder of them (a Claude Code plugin), as the slash commands that start them:
// { 'wayfinder': 'mattpocock-skills:wayfinder' }. Empty when there is no such folder.
export function skillCommands(folder, read = (path) => readFileSync(path, 'utf8')) {
  if (!folder) return {};
  try {
    const plugin = JSON.parse(read(join(folder, '.claude-plugin', 'plugin.json')));
    if (!/^[\w-]+$/.test(plugin.name ?? '')) return {};
    const names = (Array.isArray(plugin.skills) ? plugin.skills : []).map((path) => basename(String(path))).filter((name) => /^[\w-]+$/.test(name));
    return Object.fromEntries(names.map((name) => [name, `${plugin.name}:${name}`]));
  } catch {
    return {};
  }
}

// The ways that can be started here, as the interface shows them. `commands` is what
// `skillCommands` found; `all` offers every one, for a flare0 where Claude is only pretended.
export function waysOffered(commands, all = false) {
  return WAYS.filter((way) => all || !way.skill || commands[way.skill]).map(({ id, title, does, more, ask = null, needs = false }) => ({ id, title, does, more, ask, needs }));
}
