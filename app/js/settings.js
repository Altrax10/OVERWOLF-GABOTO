/** Settings and their defaults. Stored in localStorage, which all app windows share. */

const KEY = 'gaboto.settings';

export const DEFAULTS = {
  mute: {
    enabled: true,
    /** Volume in each situation: 0 is silent, 1 is the user's own volume. */
    levels: { menu: 1, agent: 1, shopping: 1, combat: 0, dead: 1, roundEnd: 1, matchEnd: 1 },
    fadeOutMs: 400,
    fadeInMs: 1200,
    /** Wait before music returns, so it does not talk over the end of a fight. */
    returnDelayMs: 1000,
    snoozeMinutes: 5,
    /** What happens to each app at level 0: "off" leaves the app alone. */
    apps: {
      spotify: 'mute', chrome: 'mute', msedge: 'mute', firefox: 'mute', brave: 'mute', opera: 'mute',
      vivaldi: 'mute', arc: 'mute', applemusic: 'mute', itunes: 'mute', vlc: 'mute', musicbee: 'mute',
      foobar2000: 'mute', aimp: 'mute', tidal: 'mute', deezer: 'mute',
    },
  },
  clips: {
    enabled: true,
    /** A key of RESOLUTIONS in recorder.js. */
    resolution: '720',
    fps: 60,
    /** Megabits per second, or 0 to follow the resolution and FPS. */
    bitrate: 0,
    encoder: 'auto',
    preset: 'fast',
    /** Also record in the menu, not only during a match. */
    inMenu: false,
    pastSeconds: 30,
    auto: true,
    /** Kills in one round before a clip is made. */
    minKills: 2,
    onDeath: false,
    onSpikeDefused: false,
    onVictory: false,
    preSeconds: 8,
    postSeconds: 4,
    /** Record only Valorant's sound, without music and other apps. */
    gameOnly: true,
    gameVolume: 100,
    voiceChat: false,
    microphone: false,
    micDevice: '',
    micVolume: 100,
    separateTracks: false,
    cursor: false,
    indicator: 'None',
    fullMatch: false,
    autoDelete: true,
    maxGb: 20,
  },
  app: { toasts: true, sounds: true, closeOnGameStart: true },
};

export const PRESETS = {
  focus: { name: 'Focus', levels: { menu: 1, agent: 1, shopping: 0.3, combat: 0, dead: 0.3, roundEnd: 0.3, matchEnd: 1 } },
  balanced: { name: 'Balanced', levels: DEFAULTS.mute.levels },
  relaxed: { name: 'Relaxed', levels: { menu: 1, agent: 1, shopping: 1, combat: 0.15, dead: 1, roundEnd: 1, matchEnd: 1 } },
};

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Deep merge that keeps defaults for keys an older save does not have. */
export function merge(base, patch) {
  const out = { ...base };
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value === undefined) continue;
    out[key] = isObject(value) && isObject(base[key]) ? merge(base[key], value) : value;
  }
  return out;
}

export function loadSettings(storage) {
  try {
    return merge(DEFAULTS, JSON.parse(storage.getItem(KEY) ?? '{}'));
  } catch {
    return merge(DEFAULTS, {});
  }
}

export function saveSettings(storage, settings) {
  storage.setItem(KEY, JSON.stringify(settings));
}
