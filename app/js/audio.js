/** Talks to the audio plugin, and keeps a safety copy of the user's own volumes. */

const JOURNAL = 'gaboto.originalVolumes';
/** While music is turned down the plugin wants to hear from us, or it gives the volumes back by itself. */
const PING_MS = 10000;

export class Audio {
  constructor(overwolf, storage) {
    this.overwolf = overwolf;
    this.storage = storage;
    this.plugin = null;
    this.apps = {};
    this.forget = null;
    this.pinging = null;
  }

  /** Loads the plugin. If the last run ended with music turned down, brings it back. */
  async connect() {
    this.plugin = await new Promise((resolve) => {
      this.overwolf.extensions.current.getExtraObject('audio', (r) => resolve(r.success ? r.object : null));
    });
    if (!this.plugin) return false;
    const left = JSON.parse(this.storage.getItem(JOURNAL) ?? '{}');
    if (Object.keys(left).length) {
      await this.#call('restore', Object.entries(left).map(([app, volume]) => `${app}=${volume}`).join(';'));
    }
    this.storage.removeItem(JOURNAL);
    // Also without that copy, which is lost when Gaboto is removed in the middle of a round.
    await this.#call('heal', this.#controlled().join(';'));
    return true;
  }

  setApps(apps) { this.apps = apps; }

  /** Puts apps that Gaboto controls back at 100% in the Windows mixer, whatever was remembered about them. */
  repair() { return this.#call('restore', this.#controlled().map((p) => `${p}=1`).join(';')); }

  #controlled() { return Object.keys(this.apps).filter((p) => this.apps[p] !== 'off'); }

  /** @param {'mute'|'pause'} [override] Replaces what each app does at level 0. */
  async setLevel(level, fadeMs, override = null) {
    const targets = Object.entries(this.apps).filter(([, action]) => action !== 'off')
      .map(([app, action]) => `${app}:${override ?? action}`).join(';');
    const result = await this.#call('setLevel', targets, level, fadeMs);
    if (!result.success) return result;
    clearInterval(this.pinging);
    this.pinging = level < 1 ? setInterval(() => this.#call('ping'), PING_MS) : null;
    clearTimeout(this.forget);
    if (level < 1) this.storage.setItem(JOURNAL, JSON.stringify(result.originals));
    // Until the fade is over the mixer still holds a turned-down volume.
    else if (fadeMs > 0) this.forget = setTimeout(() => this.storage.removeItem(JOURNAL), fadeMs + 500);
    else this.storage.removeItem(JOURNAL);
    return result;
  }

  async listApps() {
    const result = await this.#call('listApps');
    return result.success ? result.apps : [];
  }

  /** Apps that Windows really paused, not only silenced. */
  async pausedApps() {
    const result = await this.#call('pausedApps');
    return result.success ? result.apps : [];
  }

  /** Opens a video in the player Windows uses for it. */
  openVideo(path) { return this.#call('openVideo', path); }

  /** Gives a video another name in the same folder. Answers with the name it got, which differs if it was taken. */
  renameVideo(path, name) { return this.#call('renameVideo', path, name); }

  deleteVideo(path) { return this.#call('deleteVideo', path); }

  #call(method, ...args) {
    if (!this.plugin) return Promise.resolve({ success: false, error: 'The audio plugin did not load' });
    return new Promise((resolve) => {
      this.plugin[method](...args, (json) => resolve(JSON.parse(json)));
    });
  }
}
