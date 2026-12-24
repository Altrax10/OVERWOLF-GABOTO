import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Audio } from '../app/js/audio.js';
import { Library } from '../app/js/library.js';
import { Recorder, captureSettings, reasonOf, replayIds, usableEncoders } from '../app/js/recorder.js';
import { DEFAULTS, loadSettings } from '../app/js/settings.js';

const storage = (initial = {}) => {
  const data = { ...initial };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; }, removeItem: (k) => { delete data[k]; } };
};
const event = () => { const fns = []; return { addListener: (f) => fns.push(f), fire: (e) => fns.forEach((f) => f(e)) }; };

function fakeOverwolf({ turnOn = () => ({ success: true }), silentCapture = false } = {}) {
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
          if (!silentCapture) finished({ success: true, url: 'overwolf://media/b.mp4', duration: past });
        },
        startCapture: (past, cb) => { calls.push(`start ${past}`); cb({ success: true, url: 'replay-1' }); },
        stopCapture: (id, cb) => { calls.push(`stop ${id}`); cb({ success: true, url: 'overwolf://media/a.mp4', duration: 9000 }); },
      },
    },
    streaming: {
      onStopStreaming: event(), onStreamingError: event(),
      getCapabilities: (cb) => cb({ success: true, video: [{ name: 'NVIDIA_NVENC_NEW', enabled: true }, { name: 'INTEL', enabled: true }], audioProcessCaptureSupported: true }),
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
  const recorder = new Recorder(ow, { onClip: (c) => saved.push(c), onVideo() {}, onError: (e) => errors.push(e), onState() {} }, { storage: store, wait: async () => {} });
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
  assert.deepEqual([video(0).fps, video(0).max_kbps, video(0).encoder.config.preset], [120, 12000, 'HIGH_PERFORMANCE']);
  assert.equal(video(1).encoder.config, undefined);
  assert.deepEqual([video(2).fps, video(2).encoder.name], [60, 'INTEL']);
  assert.equal(video(3).override_overwolf_setting, undefined);
});

test('shows the reason of an error, not only its type', () => {
  assert.equal(reasonOf({ error: 'StreamingErrorEvent', reason: 'failed to start game recording', additionalInfo: 'Unknown' }), 'failed to start game recording');
  assert.equal(reasonOf({ error: 'StreamingErrorEvent' }), 'StreamingErrorEvent');
});

test('finds the replay id in either form', () => {
  assert.deepEqual(replayIds({ url: 'abc' }), ['abc']);
  assert.equal(replayIds({ url: 'overwolf://media/replays/Gaboto/abc.mp4' })[1], 'abc');
});

test('saves clips, and a restart is not reported as a failure', async () => {
  const { ow, recorder, saved, errors } = setup();
  await recorder.turnOn(clips());
  recorder.start(13000);
  await recorder.stop({ tags: ['3K'], kills: 3 });
  await recorder.grab(30000, { tags: ['Manual'], kills: 0 });
  assert.deepEqual(saved.map((c) => c.tags[0]), ['3K', 'Manual']);
  recorder.restart(clips({ fps: 90 }));
  await recorder.queue;
  assert.equal(recorder.on, true);
  assert.deepEqual(errors, []);
  assert.deepEqual(ow.calls, ['turnOn', 'start 13000', 'stop replay-1', 'capture 30000', 'turnOff', 'turnOn']);
});

test('tries simpler settings until Overwolf accepts, and remembers them', async () => {
  let accept = 3;
  const turnOn = () => (--accept <= 0 ? { success: true } : { success: false, reason: 'failed to start game recording' });
  const { ow, recorder, errors, store } = setup({ turnOn });
  await recorder.turnOn(clips());
  assert.deepEqual([recorder.on, recorder.step, errors.length], [true, 2, 0]);
  await recorder.grab(1000, { tags: [], kills: 0 });

  const next = setup({ store });
  await next.recorder.turnOn(clips());
  assert.equal(next.recorder.step, 2);
  assert.equal(ow.calls.filter((c) => c === 'turnOn').length, 3);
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
  assert.deepEqual(errors, ['Klip gagal disimpan: encoder failed']);
  assert.equal(recorder.on, true);
});

test('when nothing works the user hears it once, not on every game event', async () => {
  const { ow, recorder, errors } = setup({ turnOn: () => ({ success: false, reason: 'no gpu' }) });
  for (let i = 0; i < 5; i++) await recorder.turnOn(clips());
  assert.deepEqual(errors, ['Perekam tidak bisa menyala: no gpu']);
  assert.equal(ow.calls.length, 4);
  assert.match(await recorder.report(), /no gpu/);
});

test('another recording app is named as the cause without trying other settings', async () => {
  const { ow, recorder, errors } = setup({ turnOn: () => ({ success: false, reason: 'Another app is using the replay service.' }) });
  await recorder.turnOn(clips());
  assert.match(errors[0], /Aplikasi Overwolf lain/);
  assert.equal(ow.calls.length, 1);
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
