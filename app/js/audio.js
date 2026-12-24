/** Talks to the audio plugin, and keeps a safety copy of the user's own volumes. */

const JOURNAL = 'gaboto.originalVolumes';

export class Audio {
  constructor(overwolf, storage) {
    this.overwolf = overwolf;
    this.storage = storage;
    this.plugin = null;
    this.apps = {};
    this.forget = null;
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
    return true;
  }

  setApps(apps) { this.apps = apps; }

  /** @param {'mute'|'pause'} [override] Replaces what each app does at level 0. */
  async setLevel(level, fadeMs, override = null) {
    const targets = Object.entries(this.apps).filter(([, action]) => action !== 'off')
      .map(([app, action]) => `${app}:${override ?? action}`).join(';');
    const result = await this.#call('setLevel', targets, level, fadeMs);
    if (!result.success) return result;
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

  #call(method, ...args) {
    if (!this.plugin) return Promise.resolve({ success: false, error: 'Plugin audio tidak termuat' });
    return new Promise((resolve) => {
      this.plugin[method](...args, (json) => resolve(JSON.parse(json)));
    });
  }
}
