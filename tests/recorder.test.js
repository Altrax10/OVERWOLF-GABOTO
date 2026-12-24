import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Audio } from '../app/js/audio.js';
import { Library } from '../app/js/library.js';
import { Recorder, captureSettings, pickEncoder } from '../app/js/recorder.js';
import { DEFAULTS, loadSettings } from '../app/js/settings.js';

const storage = (initial = {}) => {
  const data = { ...initial };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; }, removeItem: (k) => { delete data[k]; } };
};
const event = () => { const fns = []; return { addListener: (f) => fns.push(f), fire: (e) => fns.forEach((f) => f(e)) }; };

function fakeOverwolf({ turnOn = { success: true } } = {}) {
  const calls = [];
  const ow = {
    calls,
    media: {
      replays: {
        onCaptureError: event(), onCaptureStopped: event(),
        turnOn: (s, cb) => { calls.push('turnOn'); cb(turnOn); },
        turnOff: (cb) => { calls.push('turnOff'); ow.media.replays.onCaptureStopped.fire({ reason: 'user' }); cb({ success: true }); },
        startCapture: (past, cb) => { calls.push(`start ${past}`); cb({ success: true, url: 'replay-1' }); },
        stopCapture: (id, cb) => { calls.push(`stop ${id}`); cb({ success: true, url: 'overwolf://media/a.mp4', duration: 9000 }); },
      },
    },
    streaming: { onStopStreaming: event(), getStreamEncoders: (cb) => cb({ success: true, encoders: [{ name: 'X264', enabled: true }] }) },
  };
  return ow;
}

test('prefers a video chip over the processor', () => {
  assert.equal(pickEncoder([{ name: 'X264', enabled: true }, { name: 'AMD_AMF', enabled: true }]).name, 'AMD_AMF');
  assert.equal(pickEncoder([{ name: 'X264', enabled: true }, { name: 'INTEL', enabled: false }]).name, 'X264');
  assert.equal(pickEncoder(undefined).software, true);
});

test('records only the game sound unless voice chat is asked for', () => {
  const audio = (clips) => captureSettings({ ...DEFAULTS.clips, ...clips }, pickEncoder([]), 'x').settings.audio.game.filtered_capture;
  assert.deepEqual(audio({}), { enable: true, additional_process_names: [] });
  assert.deepEqual(audio({ voiceChat: true }).additional_process_names, ['Discord.exe']);
});

test('saves a clip, and a restart is not reported as a failure', async () => {
  const ow = fakeOverwolf();
  const clips = []; const errors = [];
  const r = new Recorder(ow, { onClip: (c) => clips.push(c), onVideo() {}, onError: (e) => errors.push(e), onState() {} });
  await r.turnOn(DEFAULTS.clips);
  r.start(13000);
  await r.stop({ tags: ['3K'], kills: 3 });
  assert.equal(clips[0].url, 'overwolf://media/a.mp4');
  assert.deepEqual(clips[0].tags, ['3K']);
  r.turnOff();
  await r.turnOn(DEFAULTS.clips);
  assert.equal(r.on, true);
  assert.deepEqual(errors, []);
  assert.deepEqual(ow.calls, ['turnOn', 'start 13000', 'stop replay-1', 'turnOff', 'turnOn']);
});

test('a failing recorder is reported once, not on every game event', async () => {
  const ow = fakeOverwolf({ turnOn: { success: false, error: 'no gpu' } });
  const errors = [];
  const r = new Recorder(ow, { onClip() {}, onVideo() {}, onError: (e) => errors.push(e), onState() {} });
  for (let i = 0; i < 5; i++) await r.turnOn(DEFAULTS.clips);
  assert.equal(errors.length, 1);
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
  assert.equal(store.getItem('amm.originalVolumes'), null);
});

test('an older or broken save still loads with defaults', () => {
  const s = loadSettings(storage({ 'amm.settings': '{"mute":{"fadeInMs":50}}' }));
  assert.equal(s.mute.fadeInMs, 50);
  assert.equal(s.mute.levels.combat, 0);
  assert.equal(loadSettings(storage({ 'amm.settings': '{oops' })).clips.pastSeconds, 30);
});
