// Updates to the Mac app. The app itself finds a newer flare0, checks it was signed with flare0's
// own key and installs it; this side only asks, with a line the app reads on this program's
// output, and hears what became of it in the lines the app writes back.

// Asks the app to look, and to offer what it finds in a window on the Mac.
export const CHECK = 'flare0: check for updates';
// Asks the app to install a newer flare0 without that window, and open again: for someone who is
// not at the Mac.
export const INSTALL = 'flare0: install the update';
// Asks the app whether there is a newer flare0, and nothing more: for showing it on a phone.
export const LOOK = 'flare0: look for an update';
// How long an install may go unanswered before it is given up on.
const ANSWER_MS = 2 * 60_000;
// The same for a look, which only reads one small file.
const LOOK_MS = 30_000;

export class Updates {
  #state = 'idle'; // 'idle', 'looking', 'downloading', 'installing', 'none' or 'failed'
  #version = null; // the newer flare0, once the app has named it
  #ready = null; // one that is downloaded already and waits for flare0 to quit
  #newer = null; // one the app has found and not downloaded
  #known = false; // the app has said whether there is a newer one
  #checking = false; // a look is on its way
  #asked = 0;
  #error = null;
  #since = 0;

  constructor({ say, now = Date.now }) {
    this.say = say;
    this.now = now;
  }

  check() {
    this.say(CHECK);
  }

  // Asks whether there is a newer flare0. The answer comes in a moment, in `status()`.
  look() {
    if (this.#working()) return this.status();
    // What an earlier install came to has been read by now.
    this.#set('idle');
    if (!this.#checking) {
      this.#checking = true;
      this.#asked = this.now();
      this.say(LOOK);
    }
    return this.status();
  }

  install() {
    if (this.#state !== 'installing') this.#set('looking', this.#ready ?? this.#newer);
    this.say(INSTALL);
    return this.status();
  }

  // A line from the app. To a look: "update available 1.2.3", "update newest", or "update unknown"
  // when it could not tell; "update ready 1.2.3" for one that is downloaded already, which it
  // also says unasked. To an install: "update found 1.2.3", "update installing 1.2.3",
  // "update none" or "update failed" with the reason.
  heard(line) {
    const [, word, rest = ''] = /^update (\w+) ?(.*)$/.exec(line.trim()) ?? [];
    const asked = this.#working();
    if (word === 'ready') this.#answer({ ready: rest || null });
    else if (word === 'available') this.#answer({ newer: rest || null });
    else if (word === 'newest') this.#answer({ newer: null });
    else if (word === 'unknown') this.#checking = false;
    else if (word === 'installing') this.#set('installing', rest || this.#version);
    else if (word === 'found' && this.#state === 'looking') {
      this.#answer({ newer: rest || null });
      this.#set('downloading', rest || null);
    } else if (word === 'none' && asked) {
      this.#answer({ newer: null });
      this.#set('none');
    } else if (word === 'failed' && asked) this.#set('failed', this.#version, rest || 'The update could not be installed.');
  }

  // `state` follows an install; `version` is the one being installed. `newer` is a newer flare0
  // the app knows of, `known` whether it has said, and `checking` whether it is being asked.
  status() {
    if (this.#state === 'looking' && this.now() - this.#since > ANSWER_MS) this.#set('failed', null, 'flare0 on the Mac did not answer. It may be asking something on its own screen.');
    if (this.#checking && this.now() - this.#asked > LOOK_MS) this.#checking = false;
    return { state: this.#state, version: this.#version, error: this.#error, newer: this.#ready ?? this.#newer, known: this.#known, checking: this.#checking };
  }

  #working() {
    return ['looking', 'downloading', 'installing'].includes(this.#state);
  }

  #answer({ ready = this.#ready, newer = this.#newer }) {
    this.#ready = ready;
    this.#newer = newer;
    this.#known = true;
    this.#checking = false;
  }

  #set(state, version = null, error = null) {
    this.#state = state;
    this.#version = version;
    this.#error = error;
    this.#since = this.now();
  }
}
