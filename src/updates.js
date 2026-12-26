// Updates to the Mac app. The app itself finds a newer flare0, checks it was signed with flare0's
// own key and installs it; this side only asks, with a line the app reads on this program's
// output, and hears what became of it in the lines the app writes back.

// Asks the app to look, and to offer what it finds in a window on the Mac.
export const CHECK = 'flare0: check for updates';
// Asks the app to install a newer flare0 without that window, and open again: for someone who is
// not at the Mac.
export const INSTALL = 'flare0: install the update';
// How long a look may go unanswered before it is given up on.
const ANSWER_MS = 2 * 60_000;

export class Updates {
  #state = 'idle'; // 'idle', 'looking', 'downloading', 'installing', 'none' or 'failed'
  #version = null; // the newer flare0, once the app has named it
  #ready = null; // one that is downloaded already and waits for flare0 to quit
  #error = null;
  #since = 0;

  constructor({ say, now = Date.now }) {
    this.say = say;
    this.now = now;
  }

  check() {
    this.say(CHECK);
  }

  install() {
    if (this.#state !== 'installing') this.#set('looking', this.#ready);
    this.say(INSTALL);
    return this.status();
  }

  // A line from the app: "update found 1.2.3", "update ready 1.2.3", "update installing 1.2.3",
  // "update none" or "update failed" with the reason.
  heard(line) {
    const [, word, rest = ''] = /^update (\w+) ?(.*)$/.exec(line.trim()) ?? [];
    const asked = ['looking', 'downloading', 'installing'].includes(this.#state);
    if (word === 'ready') this.#ready = rest || null;
    else if (word === 'installing') this.#set('installing', rest || this.#version);
    else if (word === 'found' && this.#state === 'looking') this.#set('downloading', rest || null);
    else if (word === 'none' && asked) this.#set('none');
    else if (word === 'failed' && asked) this.#set('failed', this.#version, rest || 'The update could not be installed.');
  }

  status() {
    if (this.#state === 'looking' && this.now() - this.#since > ANSWER_MS) this.#set('failed', null, 'flare0 on the Mac did not answer. It may be asking something on its own screen.');
    return { state: this.#state, version: this.#version ?? this.#ready, error: this.#error };
  }

  #set(state, version = null, error = null) {
    this.#state = state;
    this.#version = version;
    this.#error = error;
    this.#since = this.now();
  }
}
