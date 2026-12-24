/** Wraps Overwolf's replay buffer (clips) and full match recording. */

import { MAX_PAST_SECONDS } from './clip-director.js';

export const QUALITY = {
  light: { name: 'Ringan', width: 1280, height: 720, kbps: 8000 },
  balanced: { name: 'Seimbang', width: 1920, height: 1080, kbps: 15000 },
  sharp: { name: 'Tajam', width: 2560, height: 1440, kbps: 28000 },
};

/** Video chips first. X264 runs on the processor and costs far more FPS. */
const ENCODERS = [
  { name: 'NVIDIA_NVENC_NEW', label: 'NVIDIA NVENC', config: { preset: 'HIGH_PERFORMANCE', rate_control: 'RC_CBR', keyframe_interval: 2 } },
  { name: 'NVIDIA_NVENC', label: 'NVIDIA NVENC', config: { preset: 'HIGH_PERFORMANCE', rate_control: 'RC_CBR', keyframe_interval: 2 } },
  { name: 'AMD_AMF', label: 'AMD AMF', config: { preset: 'SPEED', rate_control: 'RC_CBR', keyframe_interval: 2 } },
  { name: 'INTEL', label: 'Intel Quick Sync', config: {} },
  { name: 'X264', label: 'Prosesor (x264)', software: true, config: { preset: 'ULTRAFAST', rate_control: 'RC_CBR', keyframe_interval: 2 } },
];

export function pickEncoder(available) {
  const usable = new Set((available ?? []).filter((e) => e.enabled && e.valid !== false).map((e) => e.name));
  return ENCODERS.find((e) => usable.has(e.name)) ?? ENCODERS[ENCODERS.length - 1];
}

export function captureSettings(clips, encoder, folder) {
  const quality = QUALITY[clips.quality] ?? QUALITY.light;
  return {
    settings: {
      video: {
        fps: clips.fps, width: quality.width, height: quality.height, max_kbps: quality.kbps, auto_calc_kbps: false,
        frame_size_method: 'ExactOrKeepRatio',
        buffer_length: MAX_PAST_SECONDS * 1000,
        sub_folder_name: folder,
        override_overwolf_setting: true,
        capture_desktop: { enable: false },
        indication_position: 'None',
        indication_type: 'NoIndication',
        encoder: { name: encoder.name, config: encoder.config },
      },
      audio: {
        mic: { enable: clips.microphone, volume: 100 },
        // Records the game's own sound, so your music never ends up in a clip.
        game: {
          enable: true, volume: 100,
          filtered_capture: { enable: true, additional_process_names: clips.voiceChat ? ['Discord.exe'] : [] },
        },
      },
      peripherals: { capture_mouse_cursor: 'gameOnly' },
    },
  };
}

/** After a failure, wait this long before trying to turn the recorder on again. */
const RETRY_MS = 60000;

const call = (fn) => new Promise((resolve) => fn(resolve));

export class Recorder {
  /** @param {{onClip: Function, onVideo: Function, onError: (message: string) => void, onState: Function}} events */
  constructor(overwolf, events) {
    this.overwolf = overwolf;
    this.events = events;
    this.on = false;
    this.wantOn = false;
    this.stopping = false;
    this.retryAt = 0;
    this.encoder = null;
    this.capture = null;
    this.stream = null;
    this.queue = Promise.resolve();
    const { replays } = overwolf.media;
    replays.onCaptureError.addListener((e) => this.#stopped(e.error ?? e.status));
    replays.onCaptureStopped.addListener((e) => { if (this.on && !this.stopping) this.#stopped(e.reason); });
    overwolf.streaming.onStopStreaming.addListener((e) => this.#streamStopped(e));
  }

  #stopped(reason) {
    this.on = false;
    this.retryAt = Date.now() + RETRY_MS;
    this.capture = null;
    this.events.onState();
    this.events.onError(`Perekam berhenti: ${reason ?? 'sebab tidak diketahui'}`);
  }

  /** Runs one recorder change at a time, since Overwolf refuses overlapping ones. */
  #serial(task) {
    this.queue = this.queue.then(task, task);
    return this.queue;
  }

  async detectEncoder() {
    if (this.encoder) return this.encoder;
    const result = await call((cb) => this.overwolf.streaming.getStreamEncoders(cb));
    this.encoder = pickEncoder(result.encoders);
    return this.encoder;
  }

  turnOn(clips) {
    this.wantOn = true;
    if (this.on && !this.stopping) return this.queue;
    return this.#serial(async () => {
      if (this.on || !this.wantOn || Date.now() < this.retryAt) return;
      const encoder = await this.detectEncoder();
      const result = await call((cb) => this.overwolf.media.replays.turnOn(captureSettings(clips, encoder, 'Klip'), cb));
      this.on = result.success;
      this.events.onState();
      if (result.success) return;
      this.retryAt = Date.now() + RETRY_MS;
      this.events.onError(`Perekam tidak bisa menyala: ${result.error ?? result.description}`);
    });
  }

  turnOff() {
    this.wantOn = false;
    this.retryAt = 0;
    this.stopping = this.on;
    return this.#serial(async () => {
      if (!this.on) return;
      await call((cb) => this.overwolf.media.replays.turnOff(cb));
      this.on = this.stopping = false;
      this.events.onState();
    });
  }

  /** Starts writing a clip that reaches `pastMs` back in time. */
  start(pastMs) {
    return this.#serial(async () => {
      this.capture = null;
      if (!this.on) return;
      const result = await call((cb) => this.overwolf.media.replays.startCapture(Math.round(pastMs), cb));
      if (result.success) this.capture = { id: result.url ?? result.id };
      else this.events.onError(`Klip gagal: ${result.error}`);
    });
  }

  stop(meta) {
    return this.#serial(async () => {
      if (!this.capture) return;
      const { id } = this.capture;
      this.capture = null;
      const result = await call((cb) => this.overwolf.media.replays.stopCapture(id, cb));
      if (!result.success) { this.events.onError(`Klip gagal disimpan: ${result.error}`); return; }
      this.events.onClip({
        kind: 'clip', url: result.url, path: result.path, duration: result.duration, thumbnail: result.thumbnail_url, ...meta,
      });
    });
  }

  startMatch(clips, meta) {
    return this.#serial(async () => {
      if (this.stream) return;
      const encoder = await this.detectEncoder();
      const settings = { provider: 'VideoRecorder', ...captureSettings(clips, encoder, 'Match') };
      delete settings.settings.video.buffer_length;
      const result = await call((cb) => this.overwolf.streaming.start(settings, cb));
      if (result.success) this.stream = { id: result.stream_id, meta };
      else this.events.onError(`Rekaman match gagal: ${result.error ?? result.errorDescription}`);
    });
  }

  stopMatch() {
    return this.#serial(async () => { if (this.stream) this.overwolf.streaming.stop(this.stream.id); });
  }

  #streamStopped(event) {
    if (!this.stream || event.stream_id !== this.stream.id) return;
    const { meta } = this.stream;
    this.stream = null;
    if (!event.url) { this.events.onError(`Rekaman match gagal: ${event.error ?? 'file tidak dibuat'}`); return; }
    this.events.onVideo({
      kind: 'match', url: event.url, path: event.file_path, duration: event.duration, thumbnail: null, tags: ['Full match'], kills: 0, ...meta,
    });
  }
}
