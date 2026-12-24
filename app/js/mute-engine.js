/** Decides which volume the music should have, and when to send it to the audio plugin. */

export class MuteEngine {
  /**
   * @param {{setLevel: (level: number, fadeMs: number) => void}} audio
   * @param {{now?: () => number, setTimer?: Function, clearTimer?: Function, onChange?: Function}} [env]
   */
  constructor(audio, settings, env = {}) {
    this.audio = audio;
    this.settings = settings;
    this.now = env.now ?? (() => Date.now());
    this.setTimer = env.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = env.clearTimer ?? ((id) => clearTimeout(id));
    this.onChange = env.onChange ?? (() => {});
    this.situation = null;
    this.level = 1;
    this.snoozedUntil = 0;
    this.pending = null;
    this.snoozeTimer = null;
  }

  get snoozed() { return this.now() < this.snoozedUntil; }

  /** The level the settings ask for right now. */
  get wanted() {
    if (!this.settings.enabled || this.snoozed || this.situation === null) return 1;
    return this.settings.levels[this.situation] ?? 1;
  }

  setSituation(situation) {
    if (situation === this.situation) return;
    this.situation = situation;
    this.#update(true);
    this.onChange();
  }

  /** Takes effect at once: the user is looking at the control they moved. */
  setSettings(settings) {
    this.settings = settings;
    this.#update(false, true);
    this.onChange();
  }

  /** Stops a waiting change, so a test of the sound is not interrupted by it. */
  cancelPending() {
    this.clearTimer(this.pending);
    this.pending = null;
  }

  snooze(minutes) {
    this.clearTimer(this.snoozeTimer);
    this.snoozedUntil = minutes > 0 ? this.now() + minutes * 60000 : 0;
    if (minutes > 0) {
      this.snoozeTimer = this.setTimer(() => { this.snoozedUntil = 0; this.#update(false); this.onChange(); }, minutes * 60000);
    }
    this.#update(false);
    this.onChange();
  }

  #update(mayDelay, force = false) {
    this.clearTimer(this.pending);
    this.pending = null;
    const level = this.wanted;
    if (level === this.level && !force) return;
    // Silence is urgent. Only the return of music may wait.
    if (level > this.level && mayDelay && this.settings.returnDelayMs > 0 && this.situation !== null) {
      this.pending = this.setTimer(() => { this.pending = null; this.#send(level); this.onChange(); }, this.settings.returnDelayMs);
      return;
    }
    this.#send(level);
  }

  #send(level) {
    const fade = level < this.level ? this.settings.fadeOutMs : this.settings.fadeInMs;
    this.level = level;
    this.audio.setLevel(level, fade);
  }
}
