import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Audio } from '../app/js/audio.js';
import { Library } from '../app/js/library.js';
import { Recorder, captureSettings, readCapabilities, reasonOf, usableEncoders, bitrateMbps, gameSize } from '../app/js/recorder.js';
import { DEFAULTS, loadSettings } from '../app/js/settings.js';

const storage = (initial = {}) => {
  const data = { ...initial };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; }, removeItem: (k) => { delete data[k]; } };
};
const event = () => { const fns = []; return { addListener: (f) => fns.push(f), fire: (e) => fns.forEach((f) => f(e)) }; };

/** Trimmed from the answer of a real PC (Overwolf, December 2026). */
const REAL_PC = {
  success: true,
  video: { encoders: [
    { name: 'INTEL', display_name: 'Intel® Quick Sync (uses iGPU)', enabled: false, valid: false, error_description: 'Not Supported' },
    { name: 'X264', display_name: 'X264 (uses CPU)', enabled: true, valid: true, presets: ['ULTRAFAST'] },
    { name: 'NVIDIA_NVENC_NEW', display_name: 'NVIDIA® NVENC New (uses GPU)', enabled: true, valid: true, presets: ['DEFAULT', 'HIGH_PERFORMANCE'] },
    { name: 'NVIDIA_NVENC_HEVC', display_name: 'NVIDIA® NVENC HEVC (uses GPU)', enabled: true, valid: true, presets: ['DEFAULT', 'HIGH_PERFORMANCE'] },
    { name: 'AMD_AMF', display_name: 'AMD® HW H.264 (uses GPU)', enabled: false, valid: false },
  ] },
  audio: {
    devices: [{ display_name: 'Speakers', device_id: 'out', can_record: false }, { display_name: 'Microphone', device_id: 'in', can_record: true }],
    audioProcessCaptureSupported: true,
  },
};

function fakeOverwolf({ turnOn = () => ({ success: true }), silentCapture = false, capabilities = () => REAL_PC } = {}) {
  const calls = [];
  const ow = {
    calls,
    media: {
      replays: {
        onCaptureError: event(), onCaptureStopped: event(),
        turnOn: (s, cb) => { calls.push('turnOn'); cb(turnOn()); },
        turnOff: (cb) => { calls.push('turnOff'); ow.media.replays.onCaptureStopped.fire({ reason: 'user' }); cb({ success: true }); },
        capture: (past, future, finished, cb) => {
          calls.push(`capture ${past}`);
          cb({ success: true });
          // As on a real PC: without a future part the clip never ends by itself.
          if (!silentCapture && future > 0) finished({ success: true, url: 'overwolf://media/b.mp4', duration: past });
        },
      },
    },
    streaming: {
      onStopStreaming: event(), onStreamingError: event(),
      getCapabilities: (cb) => cb(capabilities()),
      getActiveRecordingApps: (cb) => cb({ success: true, streaming: [] }),
    },
  };
  return ow;
}

const pc = (patch = {}) => ({ encoders: usableEncoders([{ name: 'NVIDIA_NVENC_NEW', enabled: true }, { name: 'INTEL', enabled: true }]), filteredAudio: true, mics: [], ...patch });
const clips = (patch = {}) => ({ ...DEFAULTS.clips, ...patch });

function setup(options) {
  const ow = fakeOverwolf(options);
  const saved = []; const errors = [];
  const store = options?.store ?? storage();
  const recorder = new Recorder(ow, { onClip: (c) => saved.push(c), onVideo() {}, onError: (e) => errors.push(e), onState() {} }, { storage: store, restartDelay: 0, wait: async () => {} });
  return { ow, recorder, saved, errors, store };
}

test('prefers a video chip over the processor', () => {
  assert.equal(usableEncoders([{ name: 'X264', enabled: true }, { name: 'AMD_AMF', enabled: true }])[0].name, 'AMD_AMF');
  assert.deepEqual(usableEncoders([{ name: 'X264', enabled: true }, { name: 'INTEL', enabled: false }]).map((e) => e.name), ['X264']);
  assert.equal(usableEncoders(undefined)[0].software, true);
});

test('records only the game sound, where Windows can do that', () => {
  const filter = (c, p) => captureSettings(clips(c), pc(p), 'x').settings.audio.game.filtered_capture;
  assert.deepEqual(filter(), { enable: true, additional_process_names: [] });
  assert.deepEqual(filter({ voiceChat: true }).additional_process_names, ['Discord.exe']);
  assert.equal(filter({}, { filteredAudio: false }), undefined);
  assert.equal(filter({ gameOnly: false }), undefined);
});

test('higher FPS gets more bitrate, and each fallback asks for less', () => {
  const video = (step) => captureSettings(clips({ fps: 120 }), pc(), 'x', step).settings.video;
  assert.deepEqual([video(0).fps, video(0).max_kbps, video(0).encoder.config.preset], [120, 20000, 'HIGH_PERFORMANCE']);
  assert.equal(video(1).encoder.config, undefined);
  assert.deepEqual([video(2).fps, video(2).max_kbps, video(2).encoder], [120, 20000, undefined]);
  assert.equal(video(3).override_overwolf_setting, undefined);
  assert.deepEqual([video(4).fps, video(4).encoder.name], [60, 'X264']);
});

test('reads the capabilities of a real PC', () => {
  const real = readCapabilities(REAL_PC);
  assert.deepEqual(real.encoders.map((e) => e.name), ['NVIDIA_NVENC_NEW', 'X264', 'NVIDIA_NVENC_HEVC']);
  assert.equal(real.encoders[2].label, 'NVIDIA NVENC HEVC');
  assert.equal(real.encoders[2].presets.fast, 'HIGH_PERFORMANCE');
  assert.equal(real.filteredAudio, true);
  assert.deepEqual(real.mics, [{ id: 'in', name: 'Microphone' }]);
  assert.equal(readCapabilities({ success: false }).encoders[0].name, 'X264');
});

test('a mistake inside Gaboto is shown, and does not block the recorder for good', async () => {
  const { recorder, errors } = setup({ capabilities: () => ({ success: true, video: { encoders: 'x' } }) });
  await recorder.turnOn(clips());
  assert.match(errors[0], /Error in Gaboto/);
  assert.match(await recorder.report(), /Gaboto error/);
  await recorder.turnOff();
  assert.equal(recorder.retryAt, 0);
});

test('shows the reason of an error, not only its type', () => {
  assert.equal(reasonOf({ error: 'StreamingErrorEvent', reason: 'failed to start game recording', additionalInfo: 'Unknown' }), 'failed to start game recording');
  assert.equal(reasonOf({ error: 'StreamingErrorEvent' }), 'StreamingErrorEvent');
});

test('saves clips, and a restart is not reported as a failure', async () => {
  const { ow, recorder, saved, errors } = setup();
  await recorder.turnOn(clips());
  await recorder.grab(13000, { tags: ['3K'], kills: 3 });
  await recorder.grab(30000, { tags: ['Manual'], kills: 0 });
  assert.deepEqual(saved.map((c) => c.tags[0]), ['3K', 'Manual']);
  recorder.restart(clips({ fps: 90 }));
  recorder.restart(clips({ fps: 120 }));
  await new Promise((r) => setTimeout(r, 5));
  await recorder.queue;
  assert.equal(recorder.on, true);
  assert.deepEqual(errors, []);
  assert.deepEqual(ow.calls, ['turnOn', 'capture 13000', 'capture 30000', 'turnOff', 'turnOn']);
});

test('tries simpler settings until Overwolf accepts, and later goes back to your own', async () => {
  let accept = 3;
  const turnOn = () => (--accept <= 0 ? { success: true } : { success: false, reason: 'failed to start game recording' });
  const { ow, recorder, errors, store } = setup({ turnOn });
  await recorder.turnOn(clips());
  assert.deepEqual([recorder.on, recorder.step, errors.length], [true, 2, 0]);
  await recorder.grab(1000, { tags: [], kills: 0 });

  assert.equal(ow.calls.filter((c) => c === 'turnOn').length, 3);
  assert.match(await recorder.report(), /Last fallback: .* to step 2: failed to start game recording/);

  // The same evening the fallback stays, so a match does not begin with refusals.
  await recorder.turnOff();
  await recorder.turnOn(clips());
  assert.equal(recorder.step, 2);
  recorder.fellBackAt -= 11 * 60000;
  await recorder.turnOff();
  await recorder.turnOn(clips());
  assert.equal(recorder.step, 0);

  // A new start of Gaboto begins with your own settings too.
  const next = setup({ store });
  await next.recorder.turnOn(clips());
  assert.equal(next.recorder.step, 0);
});

test('a hiccup after a saved clip does not lower the quality, and a real drop is announced', async () => {
  const good = setup();
  await good.recorder.turnOn(clips());
  await good.recorder.grab(1000, { tags: [], kills: 0 });
  good.recorder.capture = true;
  good.ow.media.replays.onCaptureError.fire({ error: 'StreamingErrorEvent', reason: 'encoder overloaded' });
  await new Promise((r) => setTimeout(r, 5));
  await good.recorder.queue;
  assert.deepEqual([good.recorder.on, good.recorder.step], [true, 0]);

  let accept = 4;
  const bad = setup({ turnOn: () => (--accept <= 0 ? { success: true } : { success: false, reason: 'failed to start game recording' }) });
  await bad.recorder.turnOn(clips());
  assert.equal(bad.recorder.step, 3);
  assert.match(bad.errors[0], /lower quality for now/);
});

test('an error right after starting also moves to simpler settings', async () => {
  const { ow, recorder, errors } = setup();
  await recorder.turnOn(clips());
  ow.media.replays.onCaptureError.fire({ error: 'StreamingErrorEvent', reason: 'failed to start game recording' });
  await recorder.queue;
  assert.deepEqual([recorder.on, recorder.step, errors.length], [true, 1, 0]);
});

test('a clip lost to a recorder error is reported at once', async () => {
  const { ow, recorder, errors } = setup({ silentCapture: true });
  await recorder.turnOn(clips());
  const clip = recorder.grab(1000, { tags: [], kills: 0 });
  await new Promise((r) => setTimeout(r, 5));
  ow.media.replays.onCaptureError.fire({ error: 'StreamingErrorEvent', reason: 'encoder failed' });
  await clip;
  await recorder.queue;
  assert.deepEqual(errors, ['Clip could not be saved: encoder failed']);
  assert.equal(recorder.on, true);
});

test('a slow start is waited for, and leaving the match cancels it', async () => {
  const { ow, recorder, errors } = setup();
  let answer;
  ow.media.replays.turnOn = (s, cb) => { ow.calls.push('turnOn'); answer = cb; };
  recorder.turnOn(clips());
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(recorder.on, false);
  await recorder.turnOff();
  answer({ success: true });
  await recorder.queue;
  assert.equal(recorder.on, false);
  assert.deepEqual(ow.calls, ['turnOn', 'turnOff']);
  assert.deepEqual(errors, []);
});

test('"already running" is not taken for a working recorder', async () => {
  let n = 0;
  const { ow, recorder, errors } = setup({ turnOn: () => (++n === 1 ? { success: true, errorCode: 3, error: 'already running' } : { success: true, errorCode: 0 }) });
  await recorder.turnOn(clips());
  assert.deepEqual([recorder.on, recorder.step, errors.length], [true, 0, 0]);
  assert.deepEqual(ow.calls, ['turnOn', 'turnOff', 'turnOn']);
});

test('when nothing works the user hears it once, not on every game event', async () => {
  const { ow, recorder, errors } = setup({ turnOn: () => ({ success: false, reason: 'no gpu' }) });
  for (let i = 0; i < 5; i++) await recorder.turnOn(clips());
  assert.deepEqual(errors, ['The recorder could not start: no gpu']);
  assert.equal(ow.calls.filter((c) => c === 'turnOn').length, 5);
  assert.match(await recorder.report(), /no gpu/);
});

test('another recording app is named as the cause without trying other settings', async () => {
  const { ow, recorder, errors } = setup({ turnOn: () => ({ success: false, reason: 'Another app is using the replay service.' }) });
  await recorder.turnOn(clips());
  assert.match(errors[0], /Another Overwolf app/);
  assert.equal(ow.calls.filter((c) => c === 'turnOn').length, 1);
});

test('storage limit deletes the oldest clips but never favorites', async () => {
  let files = ['a', 'b', 'c'];
  const ow = { media: { videos: {
    deleteVideo: (url, cb) => { files = files.filter((f) => f !== url); cb({ success: true }); },
    getVideosSize: (cb) => cb({ success: true, totalSizeGbs: files.length }),
  } } };
  const lib = new Library(ow, storage());
  lib.add({ url: 'a', tags: [], favorite: true }); lib.add({ url: 'b', tags: [] }); lib.add({ url: 'c', tags: [] });
  await lib.enforceQuota(2);
  assert.deepEqual(files, ['a', 'c']);
  await lib.enforceQuota(0);
  assert.deepEqual(files, ['a']);
});

test('volumes left turned down by a crash are restored at the next start', async () => {
  const calls = [];
  const plugin = {
    heal: (names, cb) => cb('{"success":true}'),
    ping: (cb) => cb('{"success":true}'),
    restore: (v, cb) => { calls.push(v); cb('{"success":true}'); },
    setLevel: (t, l, f, cb) => { calls.push(`${t} ${l}`); cb('{"success":true,"originals":{"spotify":0.6}}'); },
  };
  const ow = { extensions: { current: { getExtraObject: (n, cb) => cb({ success: true, object: plugin }) } } };
  const store = storage();
  const audio = new Audio(ow, store);
  await audio.connect();
  audio.setApps({ spotify: 'mute', chrome: 'pause', vlc: 'off' });
  await audio.setLevel(0, 400);
  assert.equal(calls[0], 'spotify:mute;chrome:pause 0');
  clearInterval(audio.pinging);
  await new Audio(ow, store).connect(); // The app starts again after a crash.
  assert.equal(calls[1], 'spotify=0.6');
  assert.equal(store.getItem('gaboto.originalVolumes'), null);
});

test('an older or broken save still loads with defaults', () => {
  const s = loadSettings(storage({ 'gaboto.settings': '{"mute":{"fadeInMs":50}}' }));
  assert.equal(s.mute.fadeInMs, 50);
  assert.equal(s.mute.levels.combat, 0);
  assert.equal(loadSettings(storage({ 'gaboto.settings': '{oops' })).clips.pastSeconds, 30);
});

test('"same as the game" records real pixels, not the size after Windows scaling', () => {
  const size = gameSize({ width: 2560, height: 1440, logicalWidth: 2048, logicalHeight: 1152 });
  const { video } = captureSettings(clips({ resolution: 'game', fps: 120 }), pc(), 'Clips', 0, size).settings;
  assert.deepEqual([video.width, video.height, video.base_frame_size_source], [2560, 1440, undefined]);
  assert.ok(video.max_kbps > bitrateMbps(clips({ resolution: '1080', fps: 120 })) * 1000, 'more pixels get more bits');
  assert.equal(gameSize({ width: 300, height: 200 }), null);
  assert.equal(captureSettings(clips({ resolution: 'game' }), pc(), 'Clips').settings.video.base_frame_size_source, 'Auto');
});

test('apps left silent are healed at start, also without a saved copy', async () => {
  const calls = [];
  const plugin = { heal: (names, cb) => { calls.push(names); cb('{"success":true}'); } };
  const audio = new Audio({ extensions: { current: { getExtraObject: (_, cb) => cb({ success: true, object: plugin }) } } }, storage());
  audio.setApps({ spotify: 'mute', chrome: 'pause', discord: 'off' });
  await audio.connect();
  assert.deepEqual(calls, ['spotify;chrome']);
});
