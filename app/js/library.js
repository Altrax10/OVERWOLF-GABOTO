/** The list of saved clips. Video files stay in Overwolf's own video folder. */

const KEY = 'gaboto.clips';

export class Library {
  constructor(overwolf, storage) {
    this.overwolf = overwolf;
    this.storage = storage;
    try { this.clips = JSON.parse(storage.getItem(KEY) ?? '[]'); } catch { this.clips = []; }
  }

  #save() { this.storage.setItem(KEY, JSON.stringify(this.clips)); }

  add(clip) {
    const saved = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, createdAt: Date.now(), favorite: false, title: '', ...clip };
    this.clips.unshift(saved);
    this.#save();
    return saved;
  }

  update(id, patch) {
    const clip = this.clips.find((c) => c.id === id);
    if (!clip) return;
    Object.assign(clip, patch);
    this.#save();
  }

  /** Deletes the video file first, so a failed delete keeps the entry. */
  async remove(id) {
    const clip = this.clips.find((c) => c.id === id);
    if (!clip) return { success: true };
    const result = clip.kind === 'image' ? { success: true }
      : await new Promise((resolve) => this.overwolf.media.videos.deleteVideo(clip.url, resolve));
    if (!result.success && await this.#fileExists(clip)) return result;
    this.clips = this.clips.filter((c) => c.id !== id);
    this.#save();
    return { success: true };
  }

  #fileExists(clip) {
    if (!clip.path) return Promise.resolve(true);
    return new Promise((resolve) => this.overwolf.io.fileExists(clip.path, (r) => resolve(!r.success || r.found)));
  }

  usedGb() {
    return new Promise((resolve) => this.overwolf.media.videos.getVideosSize((r) => resolve(r.success ? r.totalSizeGbs ?? 0 : 0)));
  }

  /** Deletes the oldest clips until the total fits. Favorites are never deleted. */
  async enforceQuota(maxGb) {
    const removed = [];
    const candidates = this.clips.filter((c) => !c.favorite && c.kind !== 'image').reverse();
    for (const clip of candidates) {
      if (await this.usedGb() <= maxGb) break;
      if ((await this.remove(clip.id)).success) removed.push(clip.id);
    }
    return removed;
  }

  /** Cuts a part of a clip into a new file. The original stays. */
  async trim(id, startMs, endMs) {
    const source = this.clips.find((c) => c.id === id);
    const segments = { segments: [{ startTime: Math.round(startMs), endTime: Math.round(endMs) }] };
    const result = await new Promise((resolve) => this.overwolf.media.videos.createVideoComposition(source.url, segments, resolve));
    if (!result.success) return result;
    const { id: _, createdAt, favorite, ...rest } = source;
    const clip = this.add({
      ...rest, url: result.url, path: result.path, duration: endMs - startMs,
      title: `${source.title || source.tags.join(' ')} (potongan)`,
    });
    return { success: true, clip };
  }
}
