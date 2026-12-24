/** Wraps Overwolf's replay buffer (clips) and full match recording. */

import { MAX_PAST_SECONDS } from './clip-director.js';

export const RESOLUTIONS = {
  480: { name: '480p', width: 854, height: 480, mbps: 4 },
  720: { name: '720p', width: 1280, height: 720, mbps: 8 },
  1080: { name: '1080p', width: 1920, height: 1080, mbps: 15 },
  1440: { name: '1440p', width: 2560, height: 1440, mbps: 28 },
  game: { name: 'Sama seperti game', mbps: 15 },
};
const FPS_FACTOR = { 30: 0.7, 60: 1, 90: 1.25, 120: 1.5 };

/** Video chips first. X264 runs on the processor and costs far more FPS. */
const ENCODERS = [
  { name: 'NVIDIA_NVENC_NEW', label: 'NVIDIA NVENC', presets: { fast: 'HIGH_PERFORMANCE', balanced: 'DEFAULT', quality: 'HIGH_QUALITY' } },
  { name: 'NVIDIA_NVENC', label: 'NVIDIA NVENC (lama)', presets: { fast: 'HIGH_PERFORMANCE', balanced: 'DEFAULT', quality: 'HIGH_QUALITY' } },
  { name: 'AMD_AMF', label: 'AMD AMF', presets: { fast: 'SPEED', balanced: 'BALANCED', quality: 'QUALITY' } },
  { name: 'INTEL', label: 'Intel Quick Sync' },
  { name: 'X264', label: 'Prosesor (x264)', software: true, presets: { fast: 'ULTRAFAST', balanced: 'SUPERFAST', quality: 'VERYFAST' } },
];
const X264 = ENCODERS[ENCODERS.length - 1];

/** Encoders this PC can use, best first. One Overwolf adds later is kept with its own name. */
export function usableEncoders(available) {
  const usable = (available ?? []).filter((e) => e.enabled && e.valid !== false);
  const known = ENCODERS.filter((e) => usable.some((u) => u.name === e.name));
  const other = usable.filter((u) => !ENCODERS.some((e) => e.name === u.name)).map((u) => {
    const label = (u.display_name ?? u.name).replace(/®/g, '').replace(/\s*\(uses .*\)$/, '');
    // HEVC and AV1 versions take the same presets as the H.264 encoder of that brand.
    const brand = ENCODERS.find((e) => u.name.startsWith(e.name) && e.presets?.fast && u.presets?.includes(e.presets.fast));
    return { name: u.name, label, presets: brand?.presets };
  });
  return known.length + other.length ? [...known, ...other] : [X264];
}

/**
 * Reads getCapabilities. Overwolf 0.31x answers {video: {encoders}, audio: {devices,
 * audioProcessCaptureSupported}}, while its published types describe plain lists.
 */
export function readCapabilities(result) {
  const { video, audio } = result;
  const devices = Array.isArray(audio) ? audio : audio?.devices ?? [];
  return {
    encoders: usableEncoders(Array.isArray(video) ? video : video?.encoders),
    filteredAudio: (audio?.audioProcessCaptureSupported ?? result.audioProcessCaptureSupported) === true,
    mics: devices.filter((d) => d.can_record).map((d) => ({ id: d.device_id, name: d.display_name })),
  };
}

export function bitrateMbps(clips) {
  if (clips.bitrate > 0) return clips.bitrate;
  return Math.round((RESOLUTIONS[clips.resolution] ?? RESOLUTIONS[720]).mbps * (FPS_FACTOR[clips.fps] ?? 1));
}

/**
 * Overwolf's recorder refuses some settings on some PCs without saying which one. Each step asks
 * for less than the one before. The processor comes last because it costs the most FPS.
 */
export const STEPS = [
  { name: 'setelan pilihanmu' },
  { name: 'suara dan encoder standar', plain: true },
  { name: 'setelan bawaan Overwolf', overwolf: true },
  { name: 'prosesor, maksimal 60 FPS', plain: true, software: true, maxFps: 60 },
];

/**
 * @param {{encoders: object[], filteredAudio: boolean}} pc What this PC supports.
 */
export function captureSettings(clips, pc, folder, stepIndex = 0) {
  const step = STEPS[stepIndex];
  const buffer_length = MAX_PAST_SECONDS * 1000;
  const mic = { enable: clips.microphone, volume: clips.micVolume };
  if (clips.micDevice) mic.device_id = clips.micDevice;
  const game = { enable: clips.gameVolume > 0, volume: clips.gameVolume };
  if (step.overwolf) return { settings: { video: { buffer_length, sub_folder_name: folder }, audio: { mic, game } } };

  let encoder = pc.encoders.find((e) => e.name === clips.encoder) ?? pc.encoders[0];
  if (step.software) encoder = X264;
  const video = {
    fps: Math.min(clips.fps, step.maxFps ?? Infinity),
    max_kbps: bitrateMbps(clips) * 1000,
    auto_calc_kbps: false,
    buffer_length,
    sub_folder_name: folder,
    override_overwolf_setting: true,
    encoder: { name: encoder.name },
  };
  const { width, height } = RESOLUTIONS[clips.resolution] ?? RESOLUTIONS[720];
  if (width) Object.assign(video, { width, height, frame_size_method: 'ExactOrKeepRatio' });
  else video.base_frame_size_source = 'Auto';
  if (clips.indicator !== 'None') Object.assign(video, { indication_position: clips.indicator, indication_type: 'Dot' });
  if (!step.plain) {
    if (encoder.presets) {
      video.encoder.config = { preset: encoder.presets[clips.preset], rate_control: 'RC_CBR', keyframe_interval: 2 };
    }
    // Records the game's own sound, so your music never ends up in a clip.
    if (clips.gameOnly && pc.filteredAudio) {
      game.filtered_capture = { enable: true, additional_process_names: clips.voiceChat ? ['Discord.exe'] : [] };
    }
  }
  return {
    settings: {
      video,
      audio: { mic, game, ...(clips.separateTracks ? { separate_tracks: true } : {}) },
      peripherals: { capture_mouse_cursor: clips.cursor ? 'gameOnly' : 'none' },
    },
  };
}

/** The useful part of an Overwolf error. "error" alone is only the type of the event. */
export function reasonOf(event) {
  const parts = [event?.reason, event?.description, event?.errorDescription, event?.additionalInfo, event?.SubErrorMessage, event?.metadata ?? event?.metaData]
    .filter((p) => typeof p === 'string' && p && p !== 'Unknown');
  const unique = [...new Set(parts)];
  return unique.length ? unique.join('. ') : event?.error ?? event?.status ?? 'sebab tidak diketahui';
}

/** startCapture returns the replay id as the last part of a file name, or on its own. */
export function replayIds(result) {
  const url = result.url ?? result.id ?? '';
  const last = url.split(/[\\/]/).pop();
  return [...new Set([url, last.replace(/\.\w+$/, '')])].filter(Boolean);
}

const NOT_ABOUT_SETTINGS = /another app|disk|space/i;
const GAME_CLOSED = /not.?in.?game|quit|game.*(closed|exit)/i;
/** After every step failed, wait this long before trying again on its own. */
const GIVE_UP_MS = 60000;
/** An error this soon after starting means the recorder never really started. */
const EARLY_MS = 15000;
const ANSWER_MS = 20000;
const STEP_KEY = 'gaboto.recorderStep';
const signature = (clips) => [clips.resolution, clips.fps, clips.bitrate, clips.encoder, clips.preset, clips.gameOnly, clips.microphone, clips.micDevice].join('|');

export class Recorder {
  /**
   * @param {{onClip: Function, onVideo: Function, onError: (message: string) => void, onState: Function}} events
   * @param {{storage: Storage, wait?: (ms: number) => Promise<void>}} env
   */
  constructor(overwolf, events, { storage, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
    this.overwolf = overwolf;
    this.events = events;
    this.storage = storage;
    this.wait = wait;
    this.on = false;
    this.wantOn = false;
    this.stopping = false;
    this.retryAt = 0;
    this.startedAt = 0;
    this.step = 0;
    this.pc = null;
    this.clips = null;
    this.capture = null;
    this.failCapture = null;
    this.stream = null;
    this.log = [];
    this.queue = Promise.resolve();
    const { replays } = overwolf.media;
    replays.onCaptureError.addListener((e) => this.#stopped(e));
    replays.onCaptureStopped.addListener((e) => { if (!this.stopping) this.#stopped(e); });
    overwolf.streaming.onStopStreaming.addListener((e) => this.#streamStopped(e));
    overwolf.streaming.onStreamingError.addListener((e) => this.#streamFailed(e));
  }

  #note(what, detail) {
    this.log = [...this.log.slice(-39), { at: new Date().toISOString(), what, detail }];
  }

  /** Calls Overwolf, but never waits forever: some calls get no answer when the game closes. */
  #call(name, fn, quiet = false) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => done({ success: false, error: 'Overwolf tidak menjawab' }), ANSWER_MS);
      const done = (result) => { clearTimeout(timer); if (!quiet) this.#note(name, result); resolve(result); };
      if (name === 'capture' || name === 'stopCapture') this.failCapture = done;
      fn(done);
    });
  }

  /** Runs one recorder change at a time, since Overwolf refuses overlapping ones. */
  #serial(task) {
    this.queue = this.queue.then(task).catch((error) => {
      // A mistake in Gaboto itself. Without this it would fail in silence.
      this.#note('kesalahan Gaboto', String(error?.stack ?? error));
      this.capture = null;
      this.retryAt = Date.now() + GIVE_UP_MS;
      this.events.onError(`Kesalahan di Gaboto: ${error?.message ?? error}. Kirim laporannya lewat tombol Salin laporan.`);
    });
    return this.queue;
  }

  async detect() {
    if (this.pc) return this.pc;
    const result = await this.#call('getCapabilities', (cb) => this.overwolf.streaming.getCapabilities(cb), true);
    const pc = readCapabilities(result);
    this.#note('PC', { success: result.success, encoders: pc.encoders.map((e) => e.name), filteredAudio: pc.filteredAudio, mics: pc.mics.length });
    if (result.success) this.pc = pc;
    return pc;
  }

  turnOn(clips) {
    this.wantOn = true;
    this.clips = clips;
    if (this.on && !this.stopping) return this.queue;
    return this.#serial(() => this.#start());
  }

  async #start() {
    if (this.on || !this.wantOn || Date.now() < this.retryAt) return;
    const clips = this.clips;
    const pc = await this.detect();
    const saved = JSON.parse(this.storage.getItem(STEP_KEY) ?? 'null');
    this.step = Math.max(this.step, saved?.signature === signature(clips) ? saved.step : 0);
    while (this.wantOn) {
      const settings = captureSettings(clips, pc, 'Klip', this.step);
      this.#note(`turnOn langkah ${this.step}`, settings);
      const result = await this.#call('turnOn', (cb) => this.overwolf.media.replays.turnOn(settings, cb));
      if (result.success) {
        this.on = true;
        this.startedAt = Date.now();
        this.events.onState();
        return;
      }
      if (!this.#nextStep(reasonOf(result))) return;
      await this.wait(1500);
    }
  }

  /** Moves to simpler settings. When there are none left, tells the user and returns false. */
  #nextStep(reason) {
    if (GAME_CLOSED.test(reason)) { this.retryAt = Date.now() + 5000; return false; }
    if (this.step < STEPS.length - 1 && !NOT_ABOUT_SETTINGS.test(reason)) {
      this.step++;
      this.events.onState();
      return true;
    }
    this.step = 0;
    this.retryAt = Date.now() + GIVE_UP_MS;
    this.events.onState();
    this.events.onError(/another app/i.test(reason)
      ? 'Aplikasi Overwolf lain sedang merekam. Tutup aplikasi itu (misalnya Outplayed), lalu coba lagi.'
      : `Perekam tidak bisa menyala: ${reason}`);
    return false;
  }

  #stopped(event) {
    this.#note('perekam berhenti', event);
    if (!this.on) return;
    const failedEarly = Date.now() - this.startedAt < EARLY_MS || this.capture !== null;
    const reason = reasonOf(event);
    this.on = false;
    this.capture = null;
    this.failCapture?.({ success: false, reason }); // The clip being written is lost: do not wait for it.
    this.events.onState();
    if (!this.wantOn) return;
    if (failedEarly) {
      if (this.#nextStep(reason)) this.#serial(async () => { await this.wait(1500); await this.#start(); });
      return;
    }
    if (GAME_CLOSED.test(reason)) return;
    this.events.onError(`Perekam berhenti dan dinyalakan lagi: ${reason}`);
    this.#serial(async () => { await this.wait(1500); await this.#start(); });
  }

  /** Remembers settings that produced a real clip, so the next match starts with them. */
  #worked() {
    this.storage.setItem(STEP_KEY, JSON.stringify({ signature: signature(this.clips), step: this.step }));
  }

  turnOff() {
    this.wantOn = false;
    this.retryAt = 0;
    this.stopping = this.on;
    return this.#serial(async () => {
      if (!this.on) return;
      await this.#call('turnOff', (cb) => this.overwolf.media.replays.turnOff(cb));
      this.on = this.stopping = false;
      this.events.onState();
    });
  }

  /** Applies changed settings, starting again from the user's own choice. */
  restart(clips) {
    this.clips = clips;
    const wasWanted = this.wantOn;
    this.turnOff();
    this.step = 0;
    if (wasWanted) this.turnOn(clips);
  }

  /** Saves the last `pastMs` at once. */
  grab(pastMs, meta) {
    return this.#serial(async () => {
      if (!this.on) { this.events.onError('Klip belum tersimpan karena perekam sedang mati. Coba lagi sebentar.'); return; }
      this.capture = { past: pastMs };
      const result = await this.#call('capture', (cb) => {
        this.overwolf.media.replays.capture(Math.round(pastMs), 0, cb, (started) => { if (!started.success) cb(started); });
      });
      this.#finish(result, meta);
    });
  }

  /** Starts writing a clip that reaches `pastMs` back in time and has no fixed end. */
  start(pastMs) {
    return this.#serial(async () => {
      this.capture = null;
      if (!this.on) return;
      const result = await this.#call('startCapture', (cb) => this.overwolf.media.replays.startCapture(Math.round(pastMs), cb));
      if (result.success) this.capture = { ids: replayIds(result) };
      else this.events.onError(`Klip gagal: ${reasonOf(result)}`);
    });
  }

  stop(meta) {
    return this.#serial(async () => {
      if (!this.capture) return;
      let result = { success: false, error: 'Overwolf tidak memberi nomor klip' };
      for (const id of this.capture.ids) {
        result = await this.#call('stopCapture', (cb) => this.overwolf.media.replays.stopCapture(id, cb));
        if (result.success) break;
      }
      this.#finish(result, meta);
    });
  }

  #finish(result, meta) {
    this.capture = this.failCapture = null;
    if (!result.success) { this.events.onError(`Klip gagal disimpan: ${reasonOf(result)}`); return; }
    this.#worked();
    this.events.onClip({
      kind: 'clip', url: result.url, path: result.path, duration: result.duration, thumbnail: result.thumbnail_url, ...meta,
    });
  }

  startMatch(clips, meta) {
    return this.#serial(async () => {
      if (this.stream) return;
      const settings = { provider: 'VideoRecorder', ...captureSettings(clips, await this.detect(), 'Match', this.step) };
      delete settings.settings.video.buffer_length;
      const result = await this.#call('streaming.start', (cb) => this.overwolf.streaming.start(settings, cb));
      if (result.success) this.stream = { id: result.stream_id, meta };
      else this.events.onError(`Rekaman match gagal: ${reasonOf(result)}`);
    });
  }

  stopMatch() {
    return this.#serial(async () => { if (this.stream) this.overwolf.streaming.stop(this.stream.id); });
  }

  #streamFailed(event) {
    this.#note('rekaman match gagal', event);
    if (!this.stream || event.stream_id !== this.stream.id) return;
    this.stream = null;
    this.events.onError(`Rekaman match gagal: ${reasonOf(event)}`);
  }

  #streamStopped(event) {
    if (!this.stream || event.stream_id !== this.stream.id) return;
    const { meta } = this.stream;
    this.stream = null;
    if (!event.url) { this.events.onError(`Rekaman match gagal: ${reasonOf(event)}`); return; }
    this.events.onVideo({
      kind: 'match', url: event.url, path: event.file_path, duration: event.duration, thumbnail: null, tags: ['Full match'], kills: 0, ...meta,
    });
  }

  /** Everything needed to find out why recording fails on this PC, as text to paste. */
  async report() {
    const apps = await this.#call('getActiveRecordingApps', (cb) => this.overwolf.streaming.getActiveRecordingApps(cb));
    return [
      `Laporan perekam Gaboto, ${new Date().toISOString()}`,
      `Menyala: ${this.on}, langkah: ${this.step} (${STEPS[this.step].name})`,
      `Aplikasi yang merekam: ${(apps.streaming ?? []).map((a) => a.displayName).join(', ') || 'tidak ada'}`,
      ...this.log.map((entry) => `${entry.at} ${entry.what} ${JSON.stringify(entry.detail)}`),
    ].join('\n');
  }
}
