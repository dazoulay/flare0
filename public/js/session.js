// What kind of flare0 this page is talking to, asked once: whether it is the Mac app's own
// window (which has a welcome and phone access), and whether it is a "look around" copy.

export const session = {
  info: null,
  async load() {
    this.info ??= await fetch('/api/session')
      .then((res) => res.json())
      .catch(() => ({}));
    return this.info;
  },
};
