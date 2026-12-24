/** The only part that runs while you play. It draws nothing and reacts to game events. */

import { Audio } from '../../js/audio.js';
import { ClipDirector } from '../../js/clip-director.js';
import { measureFps } from '../../js/fps-test.js';
import { Library } from '../../js/library.js';
import { MuteEngine } from '../../js/mute-engine.js';
import { Recorder, gameSize } from '../../js/recorder.js';
import { loadSettings, merge, saveSettings } from '../../js/settings.js';
import { FEATURES, VALORANT_ID, applyEvent, applyInfo, initialState, mapName, musicSituationOf, situationOf } from '../../js/valorant.js';

const FEATURE_RETRIES = 20;
const TOAST_MS = 3200;
const AUDIO_TEST_MS = 20000;
const OVERLAY_SIZE = { width: 1180, height: 760 };
/** Changing one of these needs the recorder to start again. */
const CAPTURE_KEYS = ['resolution', 'fps', 'bitrate', 'encoder', 'preset', 'gameOnly', 'gameVolume', 'voiceChat', 'microphone', 'micDevice', 'micVolume', 'separateTracks', 'cursor', 'indicator'];

/** Overwolf may still be making the picture of a new clip. */
const RENAME_AFTER_MS = 5000;

/** The length of a video in seconds, or 0 when it cannot be opened at this address. Lets the file go again. */
function lengthOf(url) {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    const done = (seconds) => { clearTimeout(timer); video.removeAttribute('src'); video.load(); resolve(seconds); };
    const timer = setTimeout(() => done(0), 8000);
    video.onloadedmetadata = () => done(video.duration || 0);
    video.onerror = () => { if (video.hasAttribute('src')) done(0); };
    video.preload = 'metadata';
    video.src = url;
  });
}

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
    this.audioTest = null;
    this.overlayId = null;
    this.game = null;

    this.audio = new Audio(overwolf, localStorage);
    this.audio.setApps(this.settings.mute.apps);
    this.mute = new MuteEngine(this.audio, this.settings.mute, { onChange: () => this.changed() });
    this.library = new Library(overwolf, localStorage, {
      rename: (path, name) => this.audio.renameVideo(path, name),
      remove: (path) => this.audio.deleteVideo(path),
      lengthOf,
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      log: (what) => this.recorder.noteGame(what),
    });
    this.recorder = new Recorder(overwolf, {
      onClip: (clip) => this.#saved(clip),
      onVideo: (video) => this.#saved(video),
      onError: (message) => this.fail(message),
      onState: () => this.changed(),
    }, { storage: localStorage, size: () => this.gameSize });
    this.director = new ClipDirector(this.recorder, this.settings.clips);
  }

  async start() {
    overwolf.games.onGameInfoUpdated.addListener((e) => { if (e.runningChanged || e.gameChanged || e.resolutionChanged) this.#gameChanged(e.gameInfo); });
    overwolf.games.events.onInfoUpdates2.addListener((e) => this.#info(e.info));
    overwolf.games.events.onNewEvents.addListener((e) => e.events.forEach((event) => this.#event(event)));
    overwolf.settings.hotkeys.onPressed.addListener((e) => this.#hotkey(e.name));
    overwolf.extensions.onAppLaunchTriggered.addListener((e) => { if (e.origin !== 'gamelaunchevent') this.openApp(); });
    overwolf.windows.onStateChanged.addListener((e) => {
      if (e.window_id === this.overlayId && ['closed', 'hidden'].includes(e.window_state_ex)) this.overlayId = null;
      if (e.window_name === 'desktop' && e.window_state_ex === 'closed' && !this.state.running) this.quit();
    });

    addEventListener('beforeunload', () => this.audio.setLevel(1, 0));
    this.audioReady = await this.audio.connect();
    if (!this.audioReady) this.fail('The audio plugin did not load, so auto mute does not work. Restart the app.');
    overwolf.games.getRunningGameInfo((game) => this.#gameChanged(game));
    if (!location.search.includes('source=gamelaunchevent')) this.openDesktop();
    this.recorder.detect().then(() => this.changed());
    const { found, restored, ...result } = await this.library.restore();
    this.recorder.noteGame(`videos on disk ${found.length}, restored ${restored} ${JSON.stringify({ ...result, example: found[0] })}`);
    if (restored) this.changed();
    this.tidyNames();
  }

  // Shared with the desktop window ------------------------------------------------------

  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }

  changed() {
    for (const listener of [...this.listeners]) {
      try { listener(); } catch { this.listeners.delete(listener); } // Its window was closed.
    }
  }

  get gameSize() { return gameSize(this.game); }

  get situation() { return situationOf(this.state); }
  get musicSituation() { return musicSituationOf(this.state); }

  updateSettings(patch) {
    const before = this.settings;
    this.settings = merge(before, patch);
    saveSettings(localStorage, this.settings);
    this.director.settings = this.settings.clips;
    if (patch.mute) {
      this.#endAudioTest();
      this.audio.setApps(this.settings.mute.apps);
      this.mute.setSettings(this.settings.mute);
    }
    if (patch.clips) {
      if (CAPTURE_KEYS.some((k) => before.clips[k] !== this.settings.clips[k])) this.recorder.restart(this.settings.clips);
      this.#syncRecorder();
      if (patch.clips.maxGb !== undefined || patch.clips.autoDelete) this.#freeSpace().then(() => this.changed());
    }
    this.changed();
  }

  /** Inside Valorant this shows Gaboto over the game, and hides it again. */
  openApp() {
    if (this.state.running) this.toggleOverlay();
    else this.openDesktop();
  }

  toggleOverlay() {
    if (this.overlayId) { overwolf.windows.close(this.overlayId); this.overlayId = null; return; }
    overwolf.windows.obtainDeclaredWindow('overlay', (r) => {
      if (!r.success) { this.openDesktop(); return; }
      const { id } = r.window;
      this.overlayId = id;
      const screen = { width: this.game?.logicalWidth || this.game?.width || 1920, height: this.game?.logicalHeight || this.game?.height || 1080 };
      const width = Math.min(OVERLAY_SIZE.width, screen.width);
      const height = Math.min(OVERLAY_SIZE.height, screen.height);
      overwolf.windows.changeSize({ window_id: id, width, height }, () => {
        overwolf.windows.changePosition(id, Math.round((screen.width - width) / 2), Math.round((screen.height - height) / 2), () => overwolf.windows.restore(id));
      });
    });
  }

  openDesktop() {
    overwolf.windows.obtainDeclaredWindow('desktop', (r) => {
      if (r.success) overwolf.windows.restore(r.window.id, () => overwolf.windows.bringToFront(r.window.id, true, () => {}));
    });
  }

  /** Lets the user hear mute, pause and play without waiting for a round. */
  async testAudio(mode) {
    clearTimeout(this.audioTestTimer);
    this.mute.cancelPending();
    const { fadeOutMs, fadeInMs } = this.settings.mute;
    const test = { mode, text: 'One moment...' };
    this.audioTest = test;
    this.changed();
    const result = mode === 'play' ? await this.audio.setLevel(1, fadeInMs) : await this.audio.setLevel(0, fadeOutMs, mode);
    const apps = Object.keys(result.originals ?? {});
    if (!result.success) test.text = `Test failed: ${result.error}`;
    else if (mode === 'play') test.text = 'Music is playing again.';
    else if (!apps.length) test.text = 'No music app is playing. Start Spotify or YouTube first.';
    else {
      let paused = [];
      if (mode === 'pause') {
        await new Promise((r) => setTimeout(r, fadeOutMs + 900));
        paused = await this.audio.pausedApps();
      }
      const silent = apps.filter((a) => !paused.includes(a));
      test.text = '';
      test.paused = paused;
      test.silent = silent;
    }
    if (this.audioTest !== test) return; // Another test or a new round took over.
    // Never leaves the music off when the user forgets to press play.
    this.audioTestTimer = setTimeout(() => { this.#endAudioTest(); this.mute.setSettings(this.settings.mute); }, AUDIO_TEST_MS);
    this.changed();
  }

  #endAudioTest() {
    clearTimeout(this.audioTestTimer);
    this.audioTest = null;
  }

  /** For music that stays silent: full volume in Windows, then Gaboto's own level on top. */
  async repairVolumes() {
    this.#endAudioTest();
    this.mute.cancelPending();
    // Spotify may write its old volume back shortly after.
    for (const wait of [0, 1000, 2000]) {
      await new Promise((r) => setTimeout(r, wait));
      await this.audio.repair();
    }
    this.mute.setSettings(this.settings.mute);
  }

  async report() {
    const apps = (await this.audio.listApps()).map((a) => `${a.process} ${Math.round(a.volume * 100)}%${a.active ? ' playing' : ''}`);
    return [
      await this.recorder.report(),
      `Music: situation ${this.musicSituation}, mode ${this.state.mode}, respawn ${this.state.respawns}, level ${this.mute.level}, auto mute ${this.settings.mute.enabled ? 'on' : 'off'}`,
      `Windows mixer: ${apps.join(', ') || 'empty'}`,
    ].join('\n');
  }

  saveClipNow() { this.#hotkey('save_clip'); }

  async #freeSpace() {
    if (this.settings.clips.autoDelete) await this.library.enforceQuota(this.settings.clips.maxGb);
  }

  async runFpsTest() {
    if (this.fpsTest?.step && this.fpsTest.step !== 'done') return;
    const step = (name) => { this.fpsTest = { step: name }; this.changed(); };
    if (!this.state.running) { this.fpsTest = { step: 'done', success: false, error: 'Open Valorant first, then enter the Range.' }; this.changed(); return; }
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
    this.notify('Something went wrong', message);
    this.changed();
  }

  dismissError() { this.lastError = null; this.changed(); }

  // Game --------------------------------------------------------------------------------

  #gameChanged(game) {
    const running = Boolean(game?.isRunning) && Math.floor(game.id / 10) === VALORANT_ID;
    const before = JSON.stringify(this.gameSize);
    this.game = running ? game : null;
    if (running && this.gameSize && JSON.stringify(this.gameSize) !== before) {
      this.recorder.noteGame(`game size ${game.width}x${game.height}, logical ${game.logicalWidth}x${game.logicalHeight}`);
      if (this.recorder.wantOn && this.settings.clips.resolution === 'game') this.recorder.restart(this.settings.clips);
    }
    if (running === this.state.running) return;
    this.#setState({ ...initialState(), running });
    if (running) {
      this.#requestFeatures();
      if (this.settings.app.closeOnGameStart) this.#closeDesktop();
    } else {
      this.eventsReady = null;
      this.waitingToasts = [];
      if (this.overlayId) this.toggleOverlay();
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
    this.fail('Overwolf has not sent any Valorant data yet. Close Valorant and open it again.');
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
    this.#noteGame(before, next);
    if (!catchUp) this.#direct(before, next);
    if (before.inMatch && !next.inMatch) this.recorder.stopMatch();

    if (this.audioTest && musicSituationOf(before) !== this.musicSituation) {
      this.#endAudioTest();
      this.mute.setSettings(this.settings.mute);
    }
    this.mute.setSituation(this.musicSituation);
    if (situationOf(before) === 'combat' && this.situation !== 'combat') setTimeout(() => this.tidyNames(), RENAME_AFTER_MS);
    this.#syncRecorder();
    if (this.situation !== 'combat') this.#nextToast();
    this.changed();
  }

  /** Shows in the report whether kills arrive, when an automatic clip is missing. */
  #noteGame(before, next) {
    const { auto, minKills } = this.settings.clips;
    if (next.mode !== before.mode) this.recorder.noteGame(`mode ${next.mode}, auto clips ${auto ? `from ${minKills} kills` : 'off'}`);
    if (situationOf(next) !== situationOf(before)) this.recorder.noteGame(`situation ${situationOf(next)}`);
    if (next.kills !== before.kills) this.recorder.noteGame(`kill ${next.kills}`);
  }

  #direct(before, next) {
    if (next.phase === 'shopping' && before.phase !== 'shopping') this.director.newRound();
    if (next.kills < before.kills) this.director.newRound();
    for (let i = before.kills; i < next.kills; i++) this.director.kill(next.respawns);
    if (before.alive && !next.alive) this.director.death(next.respawns);
    if (next.outcome === 'victory' && before.outcome !== 'victory') this.director.victory();
  }

  /** By default the buffer only runs from agent select to the end of the match. */
  #syncRecorder() {
    if (this.fpsTest && this.fpsTest.step !== 'done') return;
    const wanted = this.settings.clips.enabled && this.situation !== null && (this.situation !== 'menu' || this.settings.clips.inMenu);
    if (wanted) this.recorder.turnOn(this.settings.clips);
    else if (this.recorder.wantOn) { this.director.flush(); this.recorder.turnOff(); }
  }

  #matchInfo() { return { map: mapName(this.state.scene), agent: this.state.agent, mode: this.state.mode }; }

  // Clips -------------------------------------------------------------------------------

  /** Files are joined and renamed while you are not fighting. */
  async tidyNames() {
    if (this.situation === 'combat') return;
    await this.library.mergeStreaks();
    await this.library.tidyNames();
    this.changed();
  }

  #hotkey(name) {
    if (name === 'save_clip') {
      if (!this.recorder.on) {
        this.fail(!this.settings.clips.enabled ? 'The recorder is off. Turn it on in the Recorder page first.'
          : !this.recorder.wantOn ? 'The recorder only starts in the Range or when a match begins.'
            : 'The recorder is still starting. This can take up to a minute. Stay in the game, then try again.');
        return;
      }
      if (this.recorder.capture) return; // The clip of the last press is still being saved.
      this.director.manual();
    } else if (name === 'screenshot') {
      overwolf.media.takeScreenshot((r) => {
        if (r.success) this.#saved({ kind: 'image', url: r.url, path: r.path, thumbnail: r.url, duration: 0, tags: ['Screenshot'], kills: 0 });
        else this.fail(`Screenshot failed: ${r.error}`);
      });
    } else if (name === 'toggle_mute') {
      const enabled = !this.settings.mute.enabled;
      this.updateSettings({ mute: { enabled } });
      this.notify(enabled ? 'Auto mute on' : 'Auto mute off', '');
    } else if (name === 'snooze') {
      const minutes = this.mute.snoozed ? 0 : this.settings.mute.snoozeMinutes;
      this.mute.snooze(minutes);
      this.notify(minutes ? `Auto mute snoozed for ${minutes} min` : 'Auto mute is back on', '');
    } else if (name === 'open_app') this.openApp();
  }

  async #saved(item) {
    const clip = this.library.add({ ...this.#matchInfo(), ...item });
    this.#beep();
    this.notify(clip.kind === 'image' ? 'Screenshot saved' : `Clip saved: ${clip.tags.join(', ')}`, clip.map ?? '', clip.thumbnail);
    this.changed();
    if (clip.kind !== 'image') {
      await this.#freeSpace();
      this.changed();
      setTimeout(() => this.tidyNames(), RENAME_AFTER_MS);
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

window.gaboto = new App();
window.gaboto.start();
