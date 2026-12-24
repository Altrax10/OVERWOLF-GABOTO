/**
 * Decides when a clip starts and ends. A fight becomes one clip: recording to file starts at
 * the kill that reaches the user's threshold (reaching back into the buffer), and each further
 * kill moves the end.
 */

/** Overwolf keeps at most 40 seconds of past video in the buffer. */
export const MAX_PAST_SECONDS = 40;
/** In respawn modes a longer gap than this starts a new streak. */
const STREAK_GAP_MS = 10000;
/** Longest a single clip may keep extending. */
const MAX_CLIP_MS = 120000;

export function killLabel(count) {
  if (count >= 5) return 'Ace';
  return count === 1 ? 'Kill' : `${count}K`;
}

export class ClipDirector {
  /**
   * @param {{start: (pastMs: number) => void, stop: (clip: {tags: string[], kills: number}) => void,
   *   grab: (pastMs: number, clip: {tags: string[], kills: number}) => void}} recorder
   */
  constructor(recorder, settings, env = {}) {
    this.recorder = recorder;
    this.settings = settings;
    this.now = env.now ?? (() => Date.now());
    this.setTimer = env.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = env.clearTimer ?? ((id) => clearTimeout(id));
    this.kills = [];
    this.clip = null;
  }

  newRound() { this.kills = []; }

  kill(respawns = false) {
    const now = this.now();
    const last = this.kills[this.kills.length - 1];
    if (respawns && last !== undefined && now - last > STREAK_GAP_MS) this.kills = [];
    this.kills.push(now);
    if (!this.settings.auto || this.kills.length < this.settings.minKills) return;
    this.#moment(this.kills[0], killLabel(this.kills.length), this.kills.length);
  }

  death(respawns = false) {
    if (this.settings.auto && this.settings.onDeath) this.#moment(this.now(), 'Mati');
    if (respawns) this.kills = [];
  }

  spikeDefused() { if (this.settings.auto && this.settings.onSpikeDefused) this.#moment(this.now(), 'Defuse'); }
  victory() { if (this.settings.auto && this.settings.onVictory) this.#moment(this.now(), 'Menang'); }

  /** The hotkey: keep the last N seconds. During an automatic clip it only adds the tag. */
  manual() {
    if (this.clip) { this.clip.tags.add('Manual'); return; }
    this.recorder.grab(this.settings.pastSeconds * 1000, { tags: ['Manual'], kills: 0 });
  }

  /** Ends an open clip now, for example when the match is over. */
  flush() { if (this.clip) this.#close(); }

  /** Forgets an open clip that the recorder could not make. */
  abort() {
    if (this.clip) this.clearTimer(this.clip.timer);
    this.clip = null;
  }

  #moment(since, tag, kills = 0) {
    const now = this.now();
    if (!this.clip) this.#open(now - since + this.settings.preSeconds * 1000, tag, kills);
    const clip = this.clip;
    if (kills > 0) {
      if (clip.killTag) clip.tags.delete(clip.killTag);
      clip.killTag = tag;
      clip.kills = kills;
    }
    clip.tags.add(tag);
    this.clearTimer(clip.timer);
    const left = MAX_CLIP_MS - (now - clip.startedAt);
    clip.timer = this.setTimer(() => this.#close(), Math.max(0, Math.min(left, this.settings.postSeconds * 1000)));
  }

  #open(pastMs, tag, kills) {
    this.clip = { startedAt: this.now(), tags: new Set([tag]), kills, killTag: null, timer: null };
    this.recorder.start(Math.min(pastMs, MAX_PAST_SECONDS * 1000));
  }

  #close() {
    const { tags, kills, timer } = this.clip;
    this.clearTimer(timer);
    this.clip = null;
    this.recorder.stop({ tags: [...tags], kills });
  }
}
