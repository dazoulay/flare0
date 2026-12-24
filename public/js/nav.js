// Which screen is showing. Views do async work, so each render gets a ticket and checks it is
// still the current one before touching the page; the one polling timer dies with its screen.

let ticket = 0;
let timer = null;
let router = () => {};

export const nav = {
  begin() {
    clearTimeout(timer);
    return ++ticket;
  },
  isCurrent: (my) => my === ticket,
  later(work, ms) {
    clearTimeout(timer);
    timer = setTimeout(work, ms);
  },
  stopTimer: () => clearTimeout(timer),
  setRouter: (route) => (router = route),
  route: () => router(),
};
