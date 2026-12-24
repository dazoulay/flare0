// Claude's questions to the owner, as a card to answer by tapping. One question is open at a
// time; the ones already answered fold down to a line that can be opened again, so a round of
// three never fills more than a phone's screen.

import { announce, h } from '../dom.js';

const RECOMMENDED = /\s*\(Recommended\)\s*$/i;
const OTHER = '\u0000other';
let cards = 0;

// What was answered, in the words the server expects: [{ picked: [labels], other }].
const given = (answer) => ({ picked: [...answer.picked].filter((label) => label !== OTHER), other: answer.picked.has(OTHER) ? answer.other.trim() : '' });
const answered = (answer) => given(answer).picked.length > 0 || given(answer).other.length > 0;
const summary = (answer) => [...given(answer).picked.map((label) => label.replace(RECOMMENDED, '')), given(answer).other].filter(Boolean).join(', ');

// `send(answers)` resolves to whether they were taken.
export function questionCard(questions, send) {
  const id = ++cards;
  const answers = questions.map(() => ({ picked: new Set(), other: '' }));
  let open = 0;
  let sending = false;
  const body = h('div', { class: 'ask-body' });
  const card = h('form', { class: 'ask', 'aria-label': questions.length === 1 ? 'A question from Claude' : `${questions.length} questions from Claude` }, body);

  const firstOpen = () => answers.findIndex((answer) => !answered(answer));
  // On to the next question still waiting; with none left, the Send button is what comes next.
  const advance = (from) => {
    const later = answers.findIndex((answer, at) => at > from && !answered(answer));
    open = later !== -1 ? later : firstOpen();
    draw(true);
  };

  // One answer to tap. `changed` is told after every change, to show what now applies.
  function option(question, at, { label, description }, changed) {
    const answer = answers[at];
    const other = label === OTHER;
    const input = h('input', { type: question.multi ? 'checkbox' : 'radio', name: `ask-${id}-${at}`, value: label, checked: answer.picked.has(label) });
    input.addEventListener('change', () => {
      if (!question.multi) answer.picked.clear();
      input.checked ? answer.picked.add(label) : answer.picked.delete(label);
      changed(other && input.checked);
    });
    // A tap on one answer of a pick-one question is the whole answer, so it moves on by itself.
    // With the keyboard, arrowing through the answers must not, so that waits for Enter or Next.
    input.addEventListener('click', (event) => {
      if (question.multi || other || event.detail === 0) return;
      setTimeout(() => open === at && answered(answer) && advance(at), 220);
    });
    return h(
      'label',
      { class: `ask-option${RECOMMENDED.test(label) ? ' rec' : ''}` },
      input,
      h('span', { class: `ask-mark${question.multi ? ' box' : ''}`, 'aria-hidden': 'true' }),
      h('span', { class: 'ask-words' }, h('span', { class: 'ask-label' }, other ? 'Something else' : label.replace(RECOMMENDED, ''), RECOMMENDED.test(label) ? h('span', { class: 'ask-rec' }, 'Recommended') : null), description ? h('small', {}, description) : null),
    );
  }

  // The question being answered. It is built once and then only its parts change, so the
  // keyboard stays on the answer it was on.
  function openQuestion(question, at) {
    const answer = answers[at];
    const own = h('textarea', { rows: 2, placeholder: 'Say it in your own words', 'aria-label': 'Your own answer', value: answer.other, hidden: !answer.picked.has(OTHER) });
    const last = answers.every((other, index) => index === at || answered(other));
    const next = h('button', { class: 'primary', type: 'submit', disabled: !answered(answer) || sending }, last ? (sending ? 'Sending…' : questions.length === 1 ? 'Send answer' : 'Send answers') : 'Next');
    // Their own words need typing, so choosing that row opens the box and puts the keyboard in it.
    const changed = (typing) => {
      own.hidden = !answer.picked.has(OTHER);
      next.disabled = !answered(answer) || sending;
      if (typing) own.focus();
    };
    own.addEventListener('input', () => {
      answer.other = own.value;
      next.disabled = !answered(answer) || sending;
    });
    return h(
      'fieldset',
      { class: 'ask-q' },
      h('legend', {}, question.header ? h('span', { class: 'chip work' }, question.header) : null, h('span', { class: 'ask-question' }, question.question)),
      question.multi ? h('p', { class: 'muted' }, 'Pick as many as you like.') : null,
      h('div', { class: 'ask-options' }, question.options.map((entry) => option(question, at, entry, changed)), option(question, at, { label: OTHER, description: '' }, changed)),
      own,
      h('div', { class: 'ask-foot' }, questions.length > 1 ? h('span', { class: 'muted' }, `Question ${at + 1} of ${questions.length}`) : h('span', {}), next),
    );
  }

  // An answered question, folded: what was asked, what was said, and a way back into it.
  const folded = (question, at) =>
    h(
      'button',
      { class: 'ask-done', type: 'button', disabled: sending, 'aria-label': `${question.question} You answered: ${summary(answers[at])}. Change this answer.`, onclick: () => ((open = at), draw(true)) },
      h('span', { class: 'ask-tick', 'aria-hidden': 'true' }, '✓'),
      h('span', { class: 'ask-words' }, h('small', {}, question.header || question.question), h('span', { class: 'ask-label' }, summary(answers[at]))),
      h('span', { class: 'ask-change', 'aria-hidden': 'true' }, 'Change'),
    );

  const waiting = (question) => h('div', { class: 'ask-later' }, h('span', { class: 'ask-tick', 'aria-hidden': 'true' }), h('span', { class: 'ask-words' }, question.header ? h('small', {}, question.header) : null, h('span', { class: 'ask-label' }, question.question)));

  function draw(moved) {
    body.replaceChildren(...questions.map((question, at) => (at === open ? openQuestion(question, at) : answered(answers[at]) ? folded(question, at) : waiting(question))));
    // Everything answered and nothing open: one button left.
    if (open === -1) body.append(h('div', { class: 'ask-foot' }, h('span', { class: 'muted' }, 'All answered'), h('button', { class: 'primary', type: 'submit', disabled: sending }, sending ? 'Sending…' : questions.length === 1 ? 'Send answer' : 'Send answers')));
    if (!moved) return;
    // The keyboard follows to the question now open, or to Send when all are answered.
    const target = open === -1 ? body.querySelector('button[type=submit]') : body.querySelector('fieldset input');
    target?.focus({ preventScroll: true });
    (open === -1 ? target : body.querySelector('fieldset'))?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    if (open !== -1) announce(`Question ${open + 1} of ${questions.length}: ${questions[open].question}`);
  }

  card.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (sending) return;
    if (open !== -1 && !answered(answers[open])) return;
    if (!answers.every(answered)) return advance(open);
    sending = true;
    draw(false);
    if (!(await send(answers.map(given)))) {
      sending = false;
      draw(false);
    }
  });

  draw(false);
  return card;
}

// Questions already answered, or passed over: what was asked, in a line each.
export const askedList = (questions) => h('ul', { class: 'asked' }, questions.map((question) => h('li', {}, question.header ? h('span', { class: 'chip' }, question.header) : null, ' ', question.question)));
