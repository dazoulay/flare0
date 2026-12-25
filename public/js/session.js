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

// Which flare0 this is, small, to sit beside its name.
export function versionTag() {
  const version = session.info?.version;
  if (!version) return null;
  const tag = document.createElement('small');
  tag.className = 'release';
  tag.textContent = `v${version}`;
  return tag;
}
