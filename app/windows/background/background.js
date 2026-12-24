/** The only part that runs while you play. It draws nothing and reacts to game events. */

import { Audio } from '../../js/audio.js';
import { ClipDirector } from '../../js/clip-director.js';
import { measureFps } from '../../js/fps-test.js';
import { Library } from '../../js/library.js';
import { MuteEngine } from '../../js/mute-engine.js';
import { Recorder } from '../../js/recorder.js';
import { loadSettings, merge, saveSettings } from '../../js/settings.js';
import { FEATURES, VALORANT_ID, applyEvent, applyInfo, initialState, mapName, situationOf } from '../../js/valorant.js';

const FEATURE_RETRIES = 20;
const TOAST_MS = 3200;

class App {
  constructor() {
    this.settings = loadSettings(localStorage);
    this.state = initialState();
    this.listeners = new Set();
    this.toast = null;
    this.waitingToasts = [];
    this.lastError = null;
    this.audioReady = null;
    this.eventsReady = null;
    this.fpsTest = null;

    this.audio = new Audio(overwolf, localStorage);
    this.audio.setApps(this.settings.mute.apps);
    this.mute = new MuteEngine(this.audio, this.settings.mute, { onChange: () => this.changed() });
    this.library = new Library(overwolf, localStorage);
    this.recorder = new Recorder(overwolf, {
      onClip: (clip) => this.#saved(clip),
      onVideo: (video) => this.#saved(video),
      onError: (message) => { this.director.abort(); this.fail(message); },
      onState: () => this.changed(),
    });
    this.director = new ClipDirector(this.recorder, this.settings.clips);
  }

  async start() {
    overwolf.games.onGameInfoUpdated.addListener((e) => { if (e.runningChanged || e.gameChanged) this.#gameChanged(e.gameInfo); });
    overwolf.games.events.onInfoUpdates2.addListener((e) => this.#info(e.info));
    overwolf.games.events.onNewEvents.addListener((e) => e.events.forEach((event) => this.#event(event)));
    overwolf.settings.hotkeys.onPressed.addListener((e) => this.#hotkey(e.name));
    overwolf.extensions.onAppLaunchTriggered.addListener((e) => { if (e.origin !== 'gamelaunchevent') this.openDesktop(); });
    overwolf.windows.onStateChanged.addListener((e) => {
      if (e.window_name === 'desktop' && e.window_state_ex === 'closed' && !this.state.running) this.quit();
    });

    this.audioReady = await this.audio.connect();
    if (!this.audioReady) this.fail('Plugin audio tidak termuat, jadi auto mute tidak jalan. Buka ulang aplikasinya.');
    overwolf.games.getRunningGameInfo((game) => this.#gameChanged(game));
    if (!location.search.includes('source=gamelaunchevent')) this.openDesktop();
    this.recorder.detectEncoder().then(() => this.changed());
  }

  // Shared with the desktop window ------------------------------------------------------

  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }

  changed() {
    for (const listener of [...this.listeners]) {
      try { listener(); } catch { this.listeners.delete(listener); } // Its window was closed.
    }
  }

  get situation() { return situationOf(this.state); }

  updateSettings(patch) {
    const before = this.settings;
    this.settings = merge(before, patch);
    saveSettings(localStorage, this.settings);
    this.director.settings = this.settings.clips;
    if (patch.mute) {
      this.audio.setApps(this.settings.mute.apps);
      this.mute.setSettings(this.settings.mute);
    }
    if (patch.clips) {
      const restart = ['quality', 'fps', 'voiceChat', 'microphone'].some((k) => before.clips[k] !== this.settings.clips[k]);
      if (restart && this.recorder.on) this.recorder.turnOff();
      this.#syncRecorder();
      if (before.clips.maxGb !== this.settings.clips.maxGb) this.library.enforceQuota(this.settings.clips.maxGb).then(() => this.changed());
    }
    this.changed();
  }

  openDesktop() {
    overwolf.windows.obtainDeclaredWindow('desktop', (r) => {
      if (r.success) overwolf.windows.restore(r.window.id, () => overwolf.windows.bringToFront(r.window.id, true, () => {}));
    });
  }

  async runFpsTest() {
    if (this.fpsTest?.step && this.fpsTest.step !== 'done') return;
    const step = (name) => { this.fpsTest = { step: name }; this.changed(); };
    if (!this.state.running) { this.fpsTest = { step: 'done', success: false, error: 'Buka Valorant dulu, lalu masuk ke Range.' }; this.changed(); return; }
    step('ready');
    await new Promise((r) => setTimeout(r, 10000));
    const result = await measureFps(overwolf, {
      onStep: step,
      setRecorder: (on) => (on ? this.recorder.turnOn(this.settings.clips) : this.recorder.turnOff()),
    });
    this.fpsTest = { step: 'done', at: Date.now(), ...result };
    this.#syncRecorder();
    this.changed();
  }

  /** Gives the music its volume back before the app closes. */
  async quit() {
    this.mute.setSituation(null);
    await this.audio.setLevel(1, 0);
    await this.recorder.turnOff();
    overwolf.windows.getCurrentWindow((r) => overwolf.windows.close(r.window.id));
  }

  fail(message) {
    this.lastError = { message, at: Date.now() };
    this.notify('Ada masalah', message);
    this.changed();
  }

  dismissError() { this.lastError = null; this.changed(); }

  // Game --------------------------------------------------------------------------------

  #gameChanged(game) {
    const running = Boolean(game?.isRunning) && Math.floor(game.id / 10) === VALORANT_ID;
    if (running === this.state.running) return;
    this.#setState({ ...initialState(), running });
    if (running) {
      this.#requestFeatures();
      if (this.settings.app.closeOnGameStart) this.#closeDesktop();
    } else {
      this.eventsReady = null;
      this.waitingToasts = [];
      // Nothing left to do once the last video is saved, so free the memory.
      setTimeout(async () => { if (!this.state.running && !(await this.#desktopIsOpen())) this.quit(); }, 20000);
    }
  }

  #desktopIsOpen() { return new Promise((resolve) => overwolf.windows.getOpenWindows((windows) => resolve(Boolean(windows?.desktop)))); }

  async #closeDesktop() {
    if (!await this.#desktopIsOpen()) return;
    overwolf.windows.obtainDeclaredWindow('desktop', (r) => { if (r.success) overwolf.windows.close(r.window.id); });
  }

  /** Overwolf's Valorant provider needs some seconds after the game opens. */
  async #requestFeatures() {
    for (let i = 0; i < FEATURE_RETRIES && this.state.running; i++) {
      const result = await new Promise((resolve) => overwolf.games.events.setRequiredFeatures(FEATURES, resolve));
      if (result.success) {
        this.eventsReady = true;
        overwolf.games.events.getInfo((r) => { if (r.success && r.res) this.#setState(applyInfo(this.state, r.res), true); });
        this.changed();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    if (!this.state.running) return;
    this.eventsReady = false;
    this.fail('Overwolf belum mengirim data game Valorant. Tutup lalu buka lagi Valorant.');
  }

  #info(info) { this.#setState(applyInfo(this.state, info)); }

  #event(event) {
    this.#setState(applyEvent(this.state, event));
    if (event.name === 'spike_defused') this.director.spikeDefused();
  }

  /** @param {boolean} catchUp True for data from before the app was listening: it makes no clips. */
  #setState(next, catchUp = false) {
    const before = this.state;
    this.state = next;
    if (!before.inMatch && next.inMatch && this.settings.clips.fullMatch) this.recorder.startMatch(this.settings.clips, this.#matchInfo());
    if (!catchUp) this.#direct(before, next);
    if (before.inMatch && !next.inMatch) this.recorder.stopMatch();

    this.mute.setSituation(this.situation);
    this.#syncRecorder();
    if (this.situation !== 'combat') this.#nextToast();
    this.changed();
  }

  #direct(before, next) {
    if (next.phase === 'shopping' && before.phase !== 'shopping') this.director.newRound();
    if (next.kills < before.kills) this.director.newRound();
    for (let i = before.kills; i < next.kills; i++) this.director.kill(next.respawns);
    if (before.alive && !next.alive) this.director.death(next.respawns);
    if (next.outcome === 'victory' && before.outcome !== 'victory') this.director.victory();
  }

  /** The buffer only runs from agent select to the end of the match, never in the menu. */
  #syncRecorder() {
    if (this.fpsTest && this.fpsTest.step !== 'done') return;
    const wanted = this.settings.clips.enabled && !['menu', null].includes(this.situation);
    if (wanted) this.recorder.turnOn(this.settings.clips);
    else if (this.recorder.wantOn) { this.director.flush(); this.recorder.turnOff(); }
  }

  #matchInfo() { return { map: mapName(this.state.scene), agent: this.state.agent, mode: this.state.mode }; }

  // Clips -------------------------------------------------------------------------------

  #hotkey(name) {
    if (name === 'save_clip') {
      if (!this.recorder.on) { this.notify('Klip belum bisa disimpan', 'Perekam menyala saat match dimulai.'); return; }
      this.director.manual();
    } else if (name === 'screenshot') {
      overwolf.media.takeScreenshot((r) => {
        if (r.success) this.#saved({ kind: 'image', url: r.url, path: r.path, thumbnail: r.url, duration: 0, tags: ['Screenshot'], kills: 0 });
        else this.fail(`Screenshot gagal: ${r.error}`);
      });
    } else if (name === 'toggle_mute') {
      const enabled = !this.settings.mute.enabled;
      this.updateSettings({ mute: { enabled } });
      this.notify(enabled ? 'Auto mute menyala' : 'Auto mute mati', '');
    } else if (name === 'snooze') {
      const minutes = this.mute.snoozed ? 0 : this.settings.mute.snoozeMinutes;
      this.mute.snooze(minutes);
      this.notify(minutes ? `Auto mute ditunda ${minutes} menit` : 'Auto mute jalan lagi', '');
    } else if (name === 'open_app') this.openDesktop();
  }

  async #saved(item) {
    const clip = this.library.add({ ...this.#matchInfo(), ...item });
    this.#beep();
    this.notify(clip.kind === 'image' ? 'Screenshot tersimpan' : `Klip tersimpan: ${clip.tags.join(', ')}`, clip.map ?? '', clip.thumbnail);
    this.changed();
    if (clip.kind !== 'image') {
      await this.library.enforceQuota(this.settings.clips.maxGb);
      this.changed();
    }
  }

  // Feedback ----------------------------------------------------------------------------

  /** Toasts wait until you are out of the fight: opening a window mid-round can cost frames. */
  notify(title, text, image = null) {
    if (!this.settings.app.toasts || !this.state.running) return;
    this.waitingToasts = [...this.waitingToasts.slice(-2), { title, text, image }];
    if (this.situation !== 'combat') this.#nextToast();
  }

  #nextToast() {
    if (this.toast || !this.waitingToasts.length) return;
    this.toast = this.waitingToasts.shift();
    overwolf.windows.obtainDeclaredWindow('toast', (r) => {
      if (!r.success) { this.toast = null; return; }
      overwolf.windows.restore(r.window.id);
      setTimeout(() => overwolf.windows.close(r.window.id, () => {
        this.toast = null;
        if (this.situation !== 'combat') this.#nextToast();
      }), TOAST_MS);
    });
  }

  /** A short quiet tick, so you know the clip was saved without looking away. */
  #beep() {
    if (!this.settings.app.sounds) return;
    const context = new AudioContext();
    const tone = context.createOscillator();
    const gain = context.createGain();
    tone.frequency.value = 880;
    gain.gain.setValueAtTime(0.06, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.18);
    tone.connect(gain).connect(context.destination);
    tone.onended = () => context.close();
    tone.start();
    tone.stop(context.currentTime + 0.2);
  }
}

window.amm = new App();
window.amm.start();
