/** The list of saved clips. Video files stay in Overwolf's own video folder. */

const KEY = 'gaboto.clips';

/** The bare file name, since one video can be written as an Overwolf url (with + for a space) or as a path. */
function fileName(location) {
  const last = String(location ?? '').split(/[\\/]/).pop().replace(/\+/g, ' ');
  try { return decodeURIComponent(last); } catch { return last; }
}

/**
 * Overwolf's own picture of a clip. It is served under the same folders as the video, whichever way the
 * video is written: overwolf://media/replays/Gaboto/..., a file url or a Windows path.
 */
export function thumbnailOf(location) {
  const parts = String(location ?? '').split(/[\\/]/);
  const from = parts.lastIndexOf('Gaboto');
  if (from < 0 || !/\.mp4$/i.test(location)) return undefined;
  const clean = (part) => fileName(part).replace(/ /g, '+');
  return `overwolf://media/thumbnails/${parts.slice(from).map(clean).join('/')}`;
}

/** Makes a list entry from nothing but the video file. Its name holds the date: "VALORANT 12-24-2026 19-19-28-289.mp4". */
export function clipFromFile(location, now = Date.now()) {
  const date = fileName(location).match(/(\d\d)-(\d\d)-(\d{4}) (\d\d)-(\d\d)-(\d\d)/);
  const [month, day, year, ...time] = date ? date.slice(1).map(Number) : [];
  const isUrl = /^[a-z]{2,}:\/\//i.test(location);
  return {
    kind: location.includes('/recordings/') ? 'match' : 'clip',
    url: isUrl ? location : encodeURI(`file:///${location.replace(/\\/g, '/')}`),
    path: isUrl ? undefined : location,
    thumbnail: thumbnailOf(location),
    createdAt: date ? new Date(year, month - 1, day, ...time).getTime() : now,
    tags: ['Klip lama'],
    kills: 0,
  };
}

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

  /**
   * Puts videos back that are on disk but not in the list, as after Gaboto was removed and installed again.
   * @returns {Promise<{success: boolean, found: string[], restored: number, error?: string}>}
   */
  async restore() {
    const result = await new Promise((resolve) => this.overwolf.media.videos.getVideos(resolve));
    const found = result.videos ?? [];
    const known = new Set(this.clips.flatMap((c) => [fileName(c.url), fileName(c.path)]));
    // Version 1.1.5 to 1.3.0 put clips back without a usable picture.
    for (const clip of this.clips) if (clip.tags.includes('Klip lama')) clip.thumbnail = thumbnailOf(clip.path ?? clip.url);
    this.#save();
    const missing = found.filter((location) => /\.mp4$/i.test(location) && !known.has(fileName(location)));
    for (const location of missing) this.add(clipFromFile(location));
    if (missing.length) {
      this.clips.sort((a, b) => b.createdAt - a.createdAt);
      this.#save();
    }
    return { success: result.success, error: result.error, found, restored: missing.length };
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
