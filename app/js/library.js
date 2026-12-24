/** The list of saved clips. Video files stay in Overwolf's own video folder. */

const KEY = 'gaboto.clips';
const JOIN_CHECKS = 8;
const JOIN_CHECK_MS = 2000;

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

/** Gaboto spoke Indonesian up to 1.3.5, also in its saved list and in its file names. */
const ENGLISH = { 'Klip lama': 'Old clip', Mati: 'Death', Menang: 'Victory' };
function inEnglish(clip) {
  const [, title, cut] = (clip.title ?? '').match(/^(.*?)( \(potongan\))?$/s);
  return { ...clip, tags: clip.tags.map((tag) => ENGLISH[tag] ?? tag), title: (ENGLISH[title] ?? title) + (cut ? ' (cut)' : '') };
}

const two = (n) => String(n).padStart(2, '0');
/** Letters and digits only, so that a name reads the same as a path and as an Overwolf url. */
const plain = (text) => String(text ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

/** "2026-12-24_19-19-28_Ascent_Jett_Ace-Headshot": sorts by date, and can be searched by map, agent or moment. */
export function niceName(clip) {
  const d = new Date(clip.createdAt);
  const date = [d.getFullYear(), two(d.getMonth() + 1), two(d.getDate())].join('-');
  const time = [d.getHours(), d.getMinutes(), d.getSeconds()].map(two).join('-');
  const what = plain(clip.title) || clip.tags.map(plain).filter(Boolean).join('-');
  return [date, time, plain(clip.map), plain(clip.agent), what].filter(Boolean).join('_');
}

const titleOf = (name) => { const words = name.replace(/[-_]+/g, ' '); return ENGLISH[words] ?? words; };

/** Makes a list entry from nothing but the video file. Its name holds the date: "VALORANT 12-24-2026 19-19-28-289.mp4", or is one of ours. */
export function clipFromFile(location, now = Date.now()) {
  const date = fileName(location).match(/(\d\d)-(\d\d)-(\d{4}) (\d\d)-(\d\d)-(\d\d)/);
  let [month, day, year, ...time] = date ? date.slice(1).map(Number) : [];
  const ours = fileName(location).match(/^(\d{4})-(\d\d)-(\d\d)_(\d\d)-(\d\d)-(\d\d)_?(.*)\.mp4$/i);
  if (ours) [year, month, day, ...time] = ours.slice(1, 7).map(Number);
  const isUrl = /^[a-z]{2,}:\/\//i.test(location);
  return {
    kind: location.includes('/recordings/') ? 'match' : 'clip',
    url: isUrl ? location : encodeURI(`file:///${location.replace(/\\/g, '/')}`),
    path: isUrl ? undefined : location,
    thumbnail: thumbnailOf(location),
    createdAt: date || ours ? new Date(year, month - 1, day, ...time).getTime() : now,
    tags: ['Old clip'],
    kills: 0,
    ...(ours && { named: true, title: titleOf(ours[7]) }),
  };
}

export class Library {
  /** @param {{rename: Function, remove: Function, lengthOf: Function, log: Function}} [files] Works on the video files themselves. */
  constructor(overwolf, storage, files = null) {
    this.files = files;
    /** The clip that is open in the player. Its file is left alone. */
    this.watching = null;
    this.renaming = Promise.resolve();
    this.overwolf = overwolf;
    this.storage = storage;
    try { this.clips = JSON.parse(storage.getItem(KEY) ?? '[]').map(inEnglish); } catch { this.clips = []; }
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
    for (const clip of this.clips) if (clip.tags.includes('Old clip') && !clip.named) clip.thumbnail = thumbnailOf(clip.path ?? clip.url);
    this.#save();
    const missing = found.filter((location) => /\.mp4$/i.test(location) && !known.has(fileName(location)));
    for (const location of missing) this.add(clipFromFile(location));
    if (missing.length) {
      this.clips.sort((a, b) => b.createdAt - a.createdAt);
      this.#save();
    }
    return { success: result.success, error: result.error, found, restored: missing.length };
  }

  /** Where the file is on disk. Overwolf serves its videos folder as overwolf://media/replays/. */
  async pathOf(clip) {
    if (clip.path) return clip.path;
    const folder = await new Promise((resolve) => this.overwolf.settings.getOverwolfVideosFolder((r) => resolve(r.path?.Value ?? '')));
    const inside = clip.url.replace(/^overwolf:\/\/media\/[^/]+\//, '').replace(/\+/g, ' ');
    return `${folder}\\${decodeURIComponent(inside).replace(/\//g, '\\')}`;
  }

  /** Gives every video file a name that tells what is in it. A file that is in use is left for the next time. */
  tidyNames() {
    this.renaming = this.renaming.then(async () => {
      for (const clip of [...this.clips]) {
        if (!this.files || this.keepNames) return;
        if (clip.kind === 'image' || clip.named || clip.id === this.watching || !this.clips.includes(clip)) continue;
        await this.#rename(clip);
      }
    }).catch((error) => this.files.log(`file name: ${error.message}`));
    return this.renaming;
  }

  async #rename(clip) {
    const path = await this.pathOf(clip);
    const result = await this.files.rename(path, niceName(clip));
    if (!result.success) { this.files.log(`file name kept: ${result.error} ${path}`); return; }
    const before = { url: clip.url, path: clip.path };
    const at = (location) => location.replace(/[^\\/]+$/, result.name);
    this.update(clip.id, { url: at(clip.url), path: at(path), named: true });
    if (await this.files.lengthOf(clip.url)) return;
    // Overwolf cannot find it under its new name, so nothing gets renamed any more.
    this.keepNames = true;
    const back = await this.files.rename(clip.path, fileName(path).replace(/\.mp4$/i, ''));
    if (back.success) this.update(clip.id, { ...before, named: false });
    this.files.log(`file name restored: ${back.success} ${path}`);
  }

  update(id, patch) {
    const clip = this.clips.find((c) => c.id === id);
    if (!clip) return;
    Object.assign(clip, patch);
    this.#save();
  }

  /** Deletes the video file first, so a failed delete keeps the entry. */
  async remove(id) {
    await this.renaming;
    return this.#removeNow(id);
  }

  async #removeNow(id) {
    const clip = this.clips.find((c) => c.id === id);
    if (!clip) return { success: true };
    const result = clip.kind === 'image' ? { success: true }
      : await new Promise((resolve) => this.overwolf.media.videos.deleteVideo(clip.url, resolve));
    if (!result.success && await this.#fileExists(clip)) {
      // Overwolf may only know the name it gave the file itself.
      if (!clip.named || !this.files || !(await this.files.remove(clip.path)).success) return result;
    }
    this.clips = this.clips.filter((c) => c.id !== id);
    this.#save();
    return { success: true };
  }

  #fileExists(clip) {
    if (!clip.path) return Promise.resolve(true);
    return new Promise((resolve) => this.overwolf.io.fileExists(clip.path, (r) => resolve(!r.success || r.found)));
  }

  /** Makes one clip of the clips that hold the kills of one round, so an ace is not a 4K and an ending. */
  mergeStreaks() {
    this.renaming = this.renaming.then(async () => {
      const ids = new Set(this.clips.map((c) => c.streak).filter(Boolean));
      for (const id of ids) {
        const parts = this.clips.filter((c) => c.streak === id).sort((a, b) => a.createdAt - b.createdAt);
        if (parts.length < 2 || parts.some((c) => c.id === this.watching)) continue;
        const start = parts.findLastIndex((c) => c.fit === 'whole');
        for (const old of parts.splice(0, Math.max(0, start))) await this.#replace(old, parts.at(-1));
        if (parts.length < 2) continue;
        if (parts.some((c) => c.fit === 'apart') || !(await this.#join(parts)).success) this.#numberParts(parts);
      }
    }).catch((error) => this.files?.log(`merge: ${error.message}`));
    return this.renaming;
  }

  /** The newer clip shows everything the old one does. */
  async #replace(old, by) {
    this.update(by.id, { favorite: by.favorite || old.favorite, title: by.title || old.title });
    const result = await this.#removeNow(old.id);
    if (!result.success) this.update(old.id, { streak: undefined, fit: undefined });
  }

  #numberParts(parts) {
    const name = parts.at(-1).tags.join(', ');
    parts.forEach((c, i) => this.update(c.id, {
      streak: undefined, fit: undefined, ...(!c.title && { title: `${name}, part ${i + 1}`, named: false }),
    }));
  }

  /** Puts clips behind each other in one file, oldest first. The parts go only once the new file proves complete. */
  join(ids) {
    const run = this.renaming.then(() => {
      const parts = this.clips.filter((c) => ids.includes(c.id) && c.kind !== 'image').sort((a, b) => a.createdAt - b.createdAt);
      return parts.length < 2 ? { success: false, error: 'choose at least two videos' } : this.#join(parts);
    }).catch((error) => ({ success: false, error: error.message }));
    this.renaming = run;
    return run;
  }

  async #join(parts) {
    if (!this.files) return { success: false, error: 'the audio plugin did not load' };
    const best = parts.reduce((a, b) => (b.kills >= a.kills ? b : a));
    const seconds = [];
    for (const part of parts) seconds.push(await this.files.lengthOf(part.url));
    const total = seconds.reduce((a, b) => a + b, 0);
    if (seconds.includes(0)) return { success: false, error: 'a clip cannot be read' };
    const result = await new Promise((resolve) => this.overwolf.media.videos.createVideoCompositionFiles(
      parts.map((c) => c.url), `${niceName(best)}_full.mp4`, resolve));
    this.files.log(`join ${parts.length} clips: ${JSON.stringify(result)}`);
    if (!result.success || !result.url) return { success: false, error: result.error ?? 'Overwolf gave no video' };
    // Overwolf may answer before the file is finished.
    let length = 0;
    for (let i = 0; i < JOIN_CHECKS && length < total * 0.9; i++) {
      if (i) await this.files.wait(JOIN_CHECK_MS);
      length = await this.files.lengthOf(result.url);
    }
    if (length < total * 0.9) {
      this.files.log(`joined clip is ${length} of ${total} seconds`);
      await new Promise((resolve) => this.overwolf.media.videos.deleteVideo(result.url, resolve));
      return { success: false, error: 'the joined clip is not complete' };
    }
    const { id: _, named, ...rest } = best;
    const clip = this.add({
      ...rest, url: result.url, path: result.path, duration: length * 1000,
      thumbnail: parts[0].thumbnail, createdAt: parts.at(-1).createdAt, fit: rest.streak && 'whole',
      favorite: parts.some((c) => c.favorite), title: best.title || parts.find((c) => c.title)?.title || '',
      tags: [...new Set([...best.tags, ...parts.flatMap((c) => c.tags).filter((t) => !/^(Kill|\dK|Ace)$/.test(t))])],
    });
    for (const part of parts) {
      const removed = await this.#removeNow(part.id);
      if (!removed.success) this.update(part.id, { streak: undefined, fit: undefined });
    }
    this.clips.sort((a, b) => b.createdAt - a.createdAt);
    this.#save();
    return { success: true, clip };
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
    await this.renaming;
    const source = this.clips.find((c) => c.id === id);
    const segments = { segments: [{ startTime: Math.round(startMs), endTime: Math.round(endMs) }] };
    const result = await new Promise((resolve) => this.overwolf.media.videos.createVideoComposition(source.url, segments, resolve));
    if (!result.success) return result;
    const { id: _, createdAt, favorite, named, streak, fit, ...rest } = source;
    const clip = this.add({
      ...rest, url: result.url, path: result.path, duration: endMs - startMs,
      title: `${source.title || source.tags.join(' ')} (cut)`,
    });
    return { success: true, clip };
  }
}
