/**
 * Decides when a clip is saved and how far it reaches back. A fight becomes one clip: each further
 * kill moves the end, and the clip is taken from the buffer once the fight is over.
 */

/** Overwolf keeps at most 40 seconds of past video in the buffer. */
export const MAX_PAST_SECONDS = 40;
/** In respawn modes a longer gap than this starts a new streak. */
const STREAK_GAP_MS = 10000;
/** Overwolf only finishes a clip that also asks for a moment of future video. */
export const FUTURE_MS = 1000;
/** The least video after the last kill, when that keeps the whole fight in one clip. */
const MIN_POST_MS = 2000;
const MAX_CLIP_MS = MAX_PAST_SECONDS * 1000;

export function killLabel(count) {
  if (count >= 5) return 'Ace';
  return count === 1 ? 'Kill' : `${count}K`;
}

export class ClipDirector {
  /** @param {{grab: (pastMs: number, clip: {tags: string[], kills: number}) => void}} recorder */
  constructor(recorder, settings, env = {}) {
    this.recorder = recorder;
    this.settings = settings;
    this.now = env.now ?? (() => Date.now());
    this.setTimer = env.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = env.clearTimer ?? ((id) => clearTimeout(id));
    this.kills = [];
    this.clip = null;
    this.lastEnd = -Infinity;
    /** The kills of this round, once they are worth a clip. */
    this.streak = null;
    this.streaks = 0;
  }

  newRound() { this.kills = []; this.streak = null; }

  kill(respawns = false) {
    const now = this.now();
    const last = this.kills[this.kills.length - 1];
    if (respawns && last !== undefined && now - last > STREAK_GAP_MS) this.newRound();
    this.kills.push(now);
    if (!this.settings.auto || this.kills.length < this.settings.minKills) return;
    this.#moment(this.kills[0], killLabel(this.kills.length), this.kills.length);
  }

  death(respawns = false) {
    if (this.settings.auto && this.settings.onDeath) this.#moment(this.now(), 'Death');
    if (respawns) this.newRound();
  }

  spikeDefused() { if (this.settings.auto && this.settings.onSpikeDefused) this.#moment(this.now(), 'Defuse'); }
  victory() { if (this.settings.auto && this.settings.onVictory) this.#moment(this.now(), 'Victory'); }

  /** The hotkey: keep the last N seconds. During an automatic clip it only adds the tag. */
  manual() {
    if (this.clip) { this.clip.tags.add('Manual'); return; }
    this.recorder.grab(this.settings.pastSeconds * 1000, { tags: ['Manual'], kills: 0 });
  }

  /** Ends an open clip now, for example when the match is over. */
  flush() { if (this.clip) this.#close(); }

  #moment(since, tag, kills = 0) {
    const now = this.now();
    const postMs = this.settings.postSeconds * 1000;
    // Never earlier than the buffer reaches, and not over a clip that was already saved.
    const from = Math.max(since - this.settings.preSeconds * 1000, now + postMs - MAX_CLIP_MS, this.lastEnd);
    this.clip ??= { from, tags: new Set(), kills: 0, killTag: null, streak: null, timer: null };
    const clip = this.clip;
    if (kills > 0 && !clip.streak) this.#join(clip, from);
    if (kills > 0 && kills >= clip.kills) {
      if (clip.killTag) clip.tags.delete(clip.killTag);
      clip.killTag = tag;
      clip.kills = kills;
      clip.tags.add(tag);
    } else if (kills === 0) clip.tags.add(tag);
    this.clearTimer(clip.timer);
    const left = clip.from + MAX_CLIP_MS - now;
    clip.timer = this.setTimer(() => this.#close(), Math.max(0, Math.min(left, postMs)));
  }

  /**
   * Ties the clip to the kills of this round. The kills before may already be in a saved clip, because the
   * next enemy took longer to find. While the buffer still holds all of it, the new clip is taken from the
   * start again ("whole") and replaces that one. Otherwise it goes on where that one ended ("next").
   */
  #join(clip, from) {
    const known = this.streak;
    this.streak ??= { id: `${Date.now()}-${++this.streaks}`, from: null, tags: [] };
    clip.streak = this.streak;
    for (const tag of clip.streak.tags) clip.tags.add(tag);
    const whole = !known || this.now() + MIN_POST_MS - known.from <= MAX_CLIP_MS;
    clip.fit = whole ? 'whole' : 'next';
    clip.from = Math.min(clip.from, whole && known ? known.from : from);
  }

  #close() {
    const { from, tags, kills, killTag, streak, fit, timer } = this.clip;
    this.clearTimer(timer);
    this.clip = null;
    this.lastEnd = this.now() + FUTURE_MS;
    if (streak) {
      streak.from ??= from;
      streak.tags = [...tags].filter((tag) => tag !== killTag);
    }
    this.recorder.grab(this.now() - from, { tags: [...tags], kills, ...(streak && { streak: streak.id, fit }) });
  }
}
