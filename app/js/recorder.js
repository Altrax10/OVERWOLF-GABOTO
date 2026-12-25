/** Wraps Overwolf's replay buffer (clips) and full match recording. */

import { FUTURE_MS, MAX_PAST_SECONDS } from './clip-director.js';

export const RESOLUTIONS = {
  480: { name: '480p', width: 854, height: 480, mbps: 7 },
  720: { name: '720p', width: 1280, height: 720, mbps: 13 },
  1080: { name: '1080p', width: 1920, height: 1080, mbps: 24 },
  1440: { name: '1440p', width: 2560, height: 1440, mbps: 38 },
  game: { name: 'Same as game', mbps: 24 },
};
const FPS_FACTOR = { 30: 0.7, 60: 1, 90: 1.3, 120: 1.55 };

/** Video chips first. X264 runs on the processor and costs far more FPS. */
const ENCODERS = [
  { name: 'NVIDIA_NVENC_NEW', label: 'NVIDIA NVENC', presets: { fast: 'HIGH_PERFORMANCE', balanced: 'DEFAULT', quality: 'HIGH_QUALITY' } },
  { name: 'NVIDIA_NVENC', label: 'NVIDIA NVENC (old)', presets: { fast: 'HIGH_PERFORMANCE', balanced: 'DEFAULT', quality: 'HIGH_QUALITY' } },
  { name: 'AMD_AMF', label: 'AMD AMF', presets: { fast: 'SPEED', balanced: 'BALANCED', quality: 'QUALITY' } },
  { name: 'INTEL', label: 'Intel Quick Sync' },
  { name: 'X264', label: 'Processor (x264)', software: true, presets: { fast: 'ULTRAFAST', balanced: 'SUPERFAST', quality: 'VERYFAST' } },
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

/**
 * The game's real size in pixels. Overwolf also gives a "logical" size, which Windows display scaling
 * makes smaller. Its own "Auto" source records at that smaller size, which looks blurry.
 */
export function gameSize(game) {
  const width = Math.max(game?.width || 0, game?.logicalWidth || 0);
  const height = Math.max(game?.height || 0, game?.logicalHeight || 0);
  // Video encoders need even numbers. A tiny window is only the game's loading splash.
  return height >= 480 ? { width: width - (width % 2), height: height - (height % 2) } : null;
}

/** @param {{width: number, height: number} | null} [size] The game's size, for "Same as game". */
export function bitrateMbps(clips, size = null) {
  if (clips.bitrate > 0) return clips.bitrate;
  const { mbps } = RESOLUTIONS[clips.resolution] ?? RESOLUTIONS[720];
  const scale = clips.resolution === 'game' && size ? (size.width * size.height / (1920 * 1080)) ** 0.75 : 1;
  return Math.min(100, Math.round(mbps * scale * (FPS_FACTOR[clips.fps] ?? 1)));
}

/**
 * Overwolf's recorder refuses some settings on some PCs without saying which one. Each step asks
 * for less than the one before. The processor comes last because it costs the most FPS.
 */
export const STEPS = [
  { name: 'your own settings' },
  { name: 'standard sound and encoder', plain: true },
  { name: "your picture quality with Overwolf's own encoder choice", plain: true, anyEncoder: true },
  { name: "Overwolf's default settings (720p, 30 FPS)", overwolf: true, lower: true },
  { name: 'the processor, 60 FPS at most', plain: true, software: true, maxFps: 60, lower: true },
];

/**
 * @param {{encoders: object[], filteredAudio: boolean}} pc What this PC supports.
 */
export function captureSettings(clips, pc, folder, stepIndex = 0, size = null) {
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
    max_kbps: bitrateMbps(clips, size) * 1000,
    auto_calc_kbps: false,
    buffer_length,
    sub_folder_name: folder,
    override_overwolf_setting: true,
    ...(step.anyEncoder ? {} : { encoder: { name: encoder.name } }),
  };
  const { width, height } = clips.resolution === 'game' ? size ?? {} : RESOLUTIONS[clips.resolution] ?? RESOLUTIONS[720];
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
  return unique.length ? unique.join('. ') : event?.error ?? event?.status ?? 'unknown reason';
}

const NOT_ABOUT_SETTINGS = /another app|disk|space/i;
/** Overwolf was still starting or stopping. The same settings deserve another try. */
const TRY_AGAIN = /off.?line|streaming stopped|already|did not answer/i;
const MAX_TRIES = 3;
const GAME_CLOSED = /not.?in.?game|quit|game.*(closed|exit)/i;
/** After every step failed, wait this long before trying again on its own. */
const GIVE_UP_MS = 60000;
/** The errorCode Overwolf adds to a turnOn that found a recorder still starting. */
const ALREADY_STREAMING = 3;
/** An error this soon after starting means the recorder never really started. */
const EARLY_MS = 15000;
const ANSWER_MS = 20000;
/** Starting took 68 seconds on a real PC, and asking again in the meantime only confuses Overwolf. */
const START_MS = 150000;
const FALLBACK_KEY = 'gaboto.lastFallback';
/** A refusal is often temporary, so simpler settings are only used this long before trying the user's own again. */
const RETRY_OWN_MS = 10 * 60000;

export class Recorder {
  /**
   * @param {{onClip: Function, onVideo: Function, onError: (message: string) => void, onState: Function}} events
   * @param {{storage: Storage, size?: () => object | null, restartDelay?: number, wait?: (ms: number) => Promise<void>}} env
   */
  constructor(overwolf, events, { storage, size = () => null, restartDelay = 1500, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
    this.overwolf = overwolf;
    this.events = events;
    this.storage = storage;
    /** Gives the game's size right now. */
    this.size = size;
    this.restartDelay = restartDelay;
    this.restartTimer = null;
    /** True from the moment Overwolf was asked to record until it was asked to stop. */
    this.asked = false;
    this.tries = 0;
    this.cancelStart = null;
    this.wait = wait;
    this.on = false;
    this.wantOn = false;
    this.stopping = false;
    this.retryAt = 0;
    this.startedAt = 0;
    this.step = 0;
    this.fellBackAt = 0;
    /** True once these settings saved a clip. A later failure then says nothing about the settings. */
    this.proven = false;
    this.pc = null;
    this.clips = null;
    /** True while a clip is being written. */
    this.capture = false;
    this.failCapture = null;
    this.stream = null;
    this.log = [];
    /** What the game reported, apart from the log above so a long match cannot push that out. */
    this.gameLog = [];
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

  noteGame(what) {
    this.gameLog = [...this.gameLog.slice(-59), `${new Date().toISOString()} ${what}`];
  }

  /** Calls Overwolf, but never waits forever: some calls get no answer when the game closes. */
  #call(name, fn, { quiet = false, timeout = ANSWER_MS } = {}) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => done({ success: false, error: 'Overwolf did not answer' }), timeout);
      const done = (result) => { clearTimeout(timer); if (!quiet) this.#note(name, result); resolve(result); };
      if (name === 'capture') this.failCapture = done;
      if (name === 'turnOn') this.cancelStart = () => done({ success: false, cancelled: true });
      fn(done);
    });
  }

  /** Runs one recorder change at a time, since Overwolf refuses overlapping ones. */
  #serial(task) {
    this.queue = this.queue.then(task).catch((error) => {
      // A mistake in Gaboto itself. Without this it would fail in silence.
      this.#note('Gaboto error', String(error?.stack ?? error));
      this.capture = false;
      this.retryAt = Date.now() + GIVE_UP_MS;
      this.events.onError(`Error in Gaboto: ${error?.message ?? error}. Use Copy report to send the details.`);
    });
    return this.queue;
  }

  async detect() {
    if (this.pc) return this.pc;
    const result = await this.#call('getCapabilities', (cb) => this.overwolf.streaming.getCapabilities(cb), { quiet: true });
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
    if (this.step > 0 && Date.now() - this.fellBackAt > RETRY_OWN_MS) { this.step = 0; this.proven = false; }
    while (this.wantOn) {
      const settings = captureSettings(clips, pc, 'Clips', this.step, this.size());
      this.#note(`turnOn step ${this.step}`, settings);
      this.asked = true;
      const result = await this.#call('turnOn', (cb) => this.overwolf.media.replays.turnOn(settings, cb), { timeout: START_MS });
      this.cancelStart = null;
      if (result.cancelled || !this.wantOn) return; // The turnOff that cancelled it is next in the queue.
      // "already running" also comes back as a success, while nothing can be saved yet.
      const ready = result.success && result.errorCode !== ALREADY_STREAMING;
      if (ready) {
        this.on = true;
        this.startedAt = Date.now();
        this.events.onState();
        if (STEPS[this.step].lower) this.events.onError(`Clips have lower quality for now. Overwolf refused your settings, so Gaboto uses ${STEPS[this.step].name} and tries yours again later.`);
        return;
      }
      await this.#release();
      if (!this.#nextStep(result.success ? 'already running' : reasonOf(result))) return;
      await this.wait(1500);
    }
  }

  /** Makes Overwolf drop the buffer, also when it is stuck halfway. */
  async #release() {
    if (!this.asked) return;
    this.asked = false;
    this.stopping = true;
    await this.#call('turnOff', (cb) => this.overwolf.media.replays.turnOff(cb));
    this.on = this.stopping = false;
  }

  /** Moves to simpler settings. When there are none left, tells the user and returns false. */
  #nextStep(reason) {
    if (GAME_CLOSED.test(reason)) { this.retryAt = Date.now() + 5000; return false; }
    if ((this.proven || TRY_AGAIN.test(reason)) && ++this.tries < MAX_TRIES) return true;
    this.tries = 0;
    if (this.step < STEPS.length - 1 && !NOT_ABOUT_SETTINGS.test(reason)) {
      this.step++;
      this.proven = false;
      this.fellBackAt = Date.now();
      this.storage.setItem(FALLBACK_KEY, `${new Date().toISOString()} to step ${this.step}: ${reason}`);
      this.events.onState();
      return true;
    }
    this.step = 0;
    this.retryAt = Date.now() + GIVE_UP_MS;
    this.events.onState();
    this.events.onError(/another app/i.test(reason)
      ? 'Another Overwolf app is recording. Close it (Outplayed, for example), then try again.'
      : `The recorder could not start: ${reason}`);
    return false;
  }

  #stopped(event) {
    this.#note('recorder stopped', event);
    if (!this.on || this.stopping) { this.failCapture?.({ success: false, reason: reasonOf(event) }); return; }
    const failedEarly = !this.proven && (Date.now() - this.startedAt < EARLY_MS || this.capture);
    const reason = reasonOf(event);
    this.on = false;
    this.capture = false;
    this.failCapture?.({ success: false, reason }); // The clip being written is lost: do not wait for it.
    this.events.onState();
    if (!this.wantOn) return;
    if (failedEarly) {
      if (this.#nextStep(reason)) this.#serial(async () => { await this.#release(); await this.wait(1500); await this.#start(); });
      return;
    }
    if (GAME_CLOSED.test(reason)) return;
    this.events.onError(`The recorder stopped and is starting again: ${reason}`);
    this.#serial(async () => { await this.#release(); await this.wait(1500); await this.#start(); });
  }

  turnOff() {
    this.wantOn = false;
    this.retryAt = 0;
    this.tries = 0;
    this.stopping = this.on;
    this.cancelStart?.();
    return this.#serial(async () => {
      await this.#release();
      this.events.onState();
    });
  }

  /** Applies changed settings, starting again from the user's own choice. Waits for the last change. */
  restart(clips) {
    this.clips = clips;
    this.step = 0;
    this.proven = false;
    clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => this.#again(), this.restartDelay);
  }

  #again() {
    if (!this.wantOn) return;
    this.turnOff();
    this.turnOn(this.clips);
  }

  /** Saves the last `pastMs` from the buffer. */
  grab(pastMs, meta) {
    const askedAt = Date.now();
    return this.#serial(async () => {
      if (!this.on) { this.events.onError('The clip was not saved because the recorder is restarting.'); return; }
      this.capture = true;
      // An earlier clip may still have been saving, so reach back that much further.
      const wanted = pastMs + Date.now() - askedAt;
      const past = Math.min(MAX_PAST_SECONDS * 1000, wanted);
      // The start has left the buffer, so this clip cannot replace the one before it.
      if (wanted > past + 500 && meta.fit) meta = { ...meta, fit: 'apart' };
      const result = await this.#call('capture', (cb) => {
        this.overwolf.media.replays.capture(Math.round(past), FUTURE_MS, cb, (started) => {
          this.#note('saving started', started);
          if (!started.success) cb(started);
        });
      });
      // If saving emptied the buffer, this one starts after the last clip instead of covering it.
      if (meta.fit === 'whole' && result.duration < past - 3000) meta = { ...meta, fit: 'next' };
      this.#finish(result, meta);
    });
  }

  #finish(result, meta) {
    this.capture = false;
    this.failCapture = null;
    if (!result.success) {
      this.events.onError(`Clip could not be saved: ${reasonOf(result)}`);
      if (this.on) this.#again(); // Frees a clip that Overwolf may still be writing.
      return;
    }
    this.tries = 0;
    this.proven = true;
    this.events.onClip({
      kind: 'clip', url: result.url, path: result.path, duration: result.duration, thumbnail: result.thumbnail_url, ...meta,
    });
  }

  startMatch(clips, meta) {
    return this.#serial(async () => {
      if (this.stream) return;
      const settings = { provider: 'VideoRecorder', ...captureSettings(clips, await this.detect(), 'Match', this.step, this.size()) };
      delete settings.settings.video.buffer_length;
      const result = await this.#call('streaming.start', (cb) => this.overwolf.streaming.start(settings, cb));
      if (result.success) this.stream = { id: result.stream_id, meta };
      else this.events.onError(`Match recording failed: ${reasonOf(result)}`);
    });
  }

  stopMatch() {
    return this.#serial(async () => { if (this.stream) this.overwolf.streaming.stop(this.stream.id); });
  }

  #streamFailed(event) {
    this.#note('match recording failed', event);
    if (!this.stream || event.stream_id !== this.stream.id) return;
    this.stream = null;
    this.events.onError(`Match recording failed: ${reasonOf(event)}`);
  }

  #streamStopped(event) {
    if (!this.stream || event.stream_id !== this.stream.id) return;
    const { meta } = this.stream;
    this.stream = null;
    if (!event.url) { this.events.onError(`Match recording failed: ${reasonOf(event)}`); return; }
    this.events.onVideo({
      kind: 'match', url: event.url, path: event.file_path, duration: event.duration, thumbnail: null, tags: ['Full match'], kills: 0, ...meta,
    });
  }

  /** Everything needed to find out why recording fails on this PC, as text to paste. */
  async report() {
    const apps = await this.#call('getActiveRecordingApps', (cb) => this.overwolf.streaming.getActiveRecordingApps(cb));
    return [
      `Gaboto recorder report, ${new Date().toISOString()}`,
      `On: ${this.on}, step: ${this.step} (${STEPS[this.step].name})`,
      `Last fallback: ${this.storage.getItem(FALLBACK_KEY) ?? 'never'}`,
      `Apps recording: ${(apps.streaming ?? []).map((a) => a.displayName).join(', ') || 'none'}`,
      ...this.log.map((entry) => `${entry.at} ${entry.what} ${JSON.stringify(entry.detail)}`),
      'In the game:',
      ...(this.gameLog.length ? this.gameLog : ['nothing yet']),
    ].join('\n');
  }
}
