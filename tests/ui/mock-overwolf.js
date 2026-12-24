/**
 * Stands in for Overwolf in a normal browser: the background app and the window under test share
 * one page. Tests drive the game through window.mock.
 */
(() => {
  const event = () => {
    const fns = new Set();
    return { addListener: (f) => fns.add(f), removeListener: (f) => fns.delete(f), fire: (e) => [...fns].forEach((f) => f(e)) };
  };
  const ok = (extra = {}) => ({ success: true, ...extra });
  const mock = (window.mock = { calls: [], files: new Set(), sizeGb: 3.4 });
  const log = (...entry) => mock.calls.push(entry);
  const onInfoUpdates2 = event(); const onNewEvents = event(); const onGameInfoUpdated = event(); const onPressed = event();
  let clipNumber = 0;

  mock.game = (isRunning) => onGameInfoUpdated.fire({ runningChanged: true, gameInfo: { isRunning, id: 216401 } });
  mock.info = (info) => onInfoUpdates2.fire({ info });
  mock.event = (name, data) => onNewEvents.fire({ events: [{ name, data }] });
  mock.press = (name) => onPressed.fire({ name });

  const plugin = {
    listApps: (cb) => setTimeout(() => cb(JSON.stringify(ok({ apps: [
      { process: 'spotify', volume: 0.7, active: true }, { process: 'chrome', volume: 1, active: true },
      { process: 'discord', volume: 1, active: false }, { process: 'valorant-win64-shipping', volume: 1, active: true },
    ] })))),
    setLevel: (targets, level, fade, cb) => { log('setLevel', level, fade, targets); setTimeout(() => cb('{"success":true,"originals":{"spotify":0.7,"chrome":1}}')); },
    pausedApps: (cb) => cb('{"success":true,"apps":["spotify"]}'),
    heal: (names, cb) => cb('{"success":true}'),
    openVideo: (path, cb) => { log('openVideo', path); cb('{"success":true}'); },
    renameVideo: (path, name, cb) => {
      log('renameVideo', path, name);
      const old = path.split('\\').pop();
      const url = [...mock.files].find((f) => f.split('/').pop().replaceAll('+', ' ') === old);
      if (!url || mock.refuseNames) { cb('{"success":false,"error":"file not found"}'); return; }
      mock.files.delete(url);
      mock.files.add(url.replace(/[^/]+$/, `${name}.mp4`));
      cb(JSON.stringify(ok({ name: `${name}.mp4` })));
    },
    ping: (cb) => cb('{"success":true}'),
    restore: (volumes, cb) => { log('restore', volumes); cb('{"success":true}'); },
  };

  window.overwolf = {
    extensions: { current: { getExtraObject: (_, cb) => cb(ok({ object: plugin })) }, onAppLaunchTriggered: event() },
    games: {
      onGameInfoUpdated,
      getRunningGameInfo: (cb) => cb(null),
      events: { onInfoUpdates2, onNewEvents, setRequiredFeatures: (_, cb) => cb(ok()), getInfo: (cb) => cb(ok({ res: {} })) },
    },
    settings: { getOverwolfVideosFolder: (cb) => cb(ok({ path: { Value: 'D:\\Videos\\Overwolf' } })), hotkeys: {
      onPressed,
      get: (cb) => cb(ok({ globals: [['save_clip', 'Save clip', 'F8'], ['screenshot', 'Take screenshot', 'F7'], ['toggle_mute', 'Turn auto mute on or off', 'Alt+M'],
        ['snooze', 'Snooze auto mute', 'Alt+N'], ['open_app', 'Open or close Gaboto', 'Alt+J']].map(([name, title, binding]) => ({ name, title, binding })) })),
      assign: (hotkey, cb) => { log('assign', hotkey); cb(ok()); },
    } },
    windows: {
      onStateChanged: event(), getMainWindow: () => window,
      getCurrentWindow: (cb) => cb(ok({ window: { id: 'w', name: new URLSearchParams(location.search).get('window') ?? 'desktop' } })), getOpenWindows: (cb) => cb({ desktop: window }),
      obtainDeclaredWindow: (name, cb) => { log('window', name); cb(ok({ window: { id: name } })); },
      restore: (_, cb) => cb?.(ok()), close: (id, cb) => { log('close', id); cb?.(ok()); },
      changeSize: (_, cb) => cb(ok()), changePosition: (_, x, y, cb) => { log('position', x, y); cb(ok()); },
      minimize() {}, bringToFront() {}, dragMove() {},
    },
    media: {
      takeScreenshot: (cb) => cb(ok({ url: 'shot.jpg', path: 'C:\\shot.jpg' })),
      replays: {
        onCaptureError: event(), onCaptureStopped: event(),
        turnOn: (settings, cb) => {
          log('turnOn', settings);
          cb(mock.rejects?.(settings) ? { success: false, error: 'StreamingErrorEvent', reason: 'failed to start game recording' } : ok());
        }, turnOff: (cb) => { log('turnOff'); cb(ok()); },
        capture: (past, future, finished, cb) => {
          log('capture', past, future);
          cb(ok());
          if (future <= 0) return; // Real Overwolf never ends such a clip.
          const url = `clip-${++clipNumber}.mp4`;
          mock.files.add(url);
          finished(ok({ url, path: `C:\\${url}`, duration: 24000 }));
        },
      },
      videos: {
        getVideos: (cb) => cb(ok({ videos: [...mock.files] })),
        getVideosSize: (cb) => cb(ok({ totalSizeGbs: mock.sizeGb })),
        deleteVideo: (url, cb) => { mock.files.delete(url); cb(ok()); },
        createVideoCompositionFiles: (files, name, cb) => { log('join', files, name); mock.files.add(name); cb(ok({ url: name, path: `C:\\${name}` })); },
        createVideoComposition: (url, segments, cb) => { log('trim', segments); cb(ok({ url: 'cut.mp4', path: 'C:\\cut.mp4' })); },
      },
    },
    streaming: {
      onStopStreaming: event(), onStreamingError: event(),
      getCapabilities: (cb) => cb(ok({
        video: { encoders: [
          { name: 'X264', display_name: 'X264 (uses CPU)', enabled: true, valid: true },
          { name: 'NVIDIA_NVENC_NEW', display_name: 'NVIDIA® NVENC New (uses GPU)', enabled: true, valid: true },
          { name: 'NVIDIA_NVENC_HEVC', display_name: 'NVIDIA® NVENC HEVC (uses GPU)', enabled: true, valid: true, presets: ['HIGH_PERFORMANCE'] },
        ] },
        audio: { devices: [{ device_id: 'm1', display_name: 'Mikrofon (HyperX)', can_record: true }], audioProcessCaptureSupported: true },
      })),
      getActiveRecordingApps: (cb) => cb(ok({ streaming: [] })),
    },
    benchmarking: { onFpsInfoReady: event(), requestFpsInfo: (_, cb) => cb(ok()), stopRequesting() {} },
    io: { fileExists: (_, cb) => cb(ok({ found: false })) },
    utils: { openWindowsExplorer: (url, cb) => cb(ok()), placeOnClipboard: (text) => log('copy', text) },
  };
})();
