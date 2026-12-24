/** Turns Overwolf's Valorant events into one plain state object. No Overwolf calls here. */

export const VALORANT_ID = 21640;
export const FEATURES = ['gep_internal', 'me', 'game_info', 'match_info', 'kill', 'death'];

const MAPS = {
  Triad: 'Haven', Duality: 'Bind', Bonsai: 'Split', Ascent: 'Ascent', Port: 'Icebox', Foxtrot: 'Breeze',
  Canyon: 'Fracture', Pitt: 'Pearl', Jam: 'Lotus', Juliett: 'Sunset', Infinity: 'Abyss', Range: 'Range',
};
const AGENTS = {
  Clay: 'Raze', Pandemic: 'Viper', Wraith: 'Omen', Hunter: 'Sova', Thorne: 'Sage', Wushu: 'Jett',
  Gumshoe: 'Cypher', Sarge: 'Brimstone', Vampire: 'Reyna', Guide: 'Skye', Stealth: 'Yoru', Rift: 'Astra',
  Grenadier: 'KAY/O', Deadeye: 'Chamber', Sprinter: 'Neon', BountyHunter: 'Fade', Mage: 'Harbor',
  AggroBot: 'Gekko', Cable: 'Deadlock', Sequoia: 'Iso', Smonk: 'Clove', Nox: 'Vyse',
  Cashew: 'Tejo', Terra: 'Waylay',
};
/** Modes where players respawn, so there are no rounds to count kills in. */
const RESPAWN_MODES = ['deathmatch', 'hurm', 'team_deathmatch', 'escalation', 'gungame'];

export const mapName = (scene) => MAPS[scene] ?? scene ?? null;
export function agentName(raw) {
  const id = String(raw ?? '').replace(/_PC_C$/, '');
  return AGENTS[id] ?? (id || null);
}

export const initialState = () => ({
  running: false, scene: null, phase: null, inMatch: false, alive: true, health: null,
  agent: null, mode: null, respawns: false, outcome: null, round: null, score: null, kills: 0,
});

/** Some values arrive as JSON text inside the update. */
function parse(value) {
  if (typeof value !== 'string' || !/^[[{]/.test(value)) return value;
  try { return JSON.parse(value); } catch { return value; }
}

const toCount = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/** Applies one info update ({match_info: {...}, me: {...}}) and returns the new state. */
export function applyInfo(state, info) {
  const next = { ...state };
  const { game_info: game = {}, match_info: match = {}, me = {}, kill = {} } = info ?? {};

  if (game.scene !== undefined && game.scene !== state.scene) {
    next.scene = game.scene;
    if (game.scene === 'MainMenu' || game.scene === 'CharacterSelectPersistentLevel') {
      Object.assign(next, { phase: null, alive: true, inMatch: false, kills: 0, round: null, score: null, outcome: null });
    }
  }
  if (me.agent !== undefined) next.agent = agentName(me.agent);
  if (match.game_mode !== undefined) {
    next.mode = parse(match.game_mode)?.mode ?? null;
    next.respawns = RESPAWN_MODES.includes(String(next.mode).toLowerCase());
  }
  if (match.round_number !== undefined) next.round = toCount(match.round_number);
  if (match.score !== undefined) next.score = parse(match.score);
  if (match.match_outcome !== undefined) next.outcome = match.match_outcome;
  if (match.round_phase !== undefined && match.round_phase !== state.phase) {
    next.phase = match.round_phase;
    if (next.phase === 'shopping') next.alive = true;
    if (next.phase === 'shopping' || next.phase === 'combat') next.inMatch = true;
    if (next.phase === 'game_end') next.inMatch = false;
  }
  if (kill.kills !== undefined) next.kills = toCount(kill.kills) ?? next.kills;
  if (me.health !== undefined) {
    next.health = toCount(me.health);
    // Covers a Sage revive and respawn modes as well as death.
    if (next.health !== null) next.alive = next.health > 0;
  }
  return next;
}

/** Applies one game event ({name, data}) and returns the new state. */
export function applyEvent(state, event) {
  switch (event.name) {
    case 'match_start':
      return { ...state, inMatch: true, alive: true, kills: 0, outcome: null, phase: null };
    case 'match_end':
      return { ...state, inMatch: false, phase: 'game_end' };
    case 'death':
      return { ...state, alive: false };
    case 'kill':
      // In deathmatch a kill also proves you respawned, in case the health update never came.
      return { ...state, kills: toCount(event.data) ?? state.kills + 1, alive: state.respawns || state.alive };
    default:
      return state;
  }
}

/** The one situation that decides the music volume, or null while Valorant is closed. */
export function situationOf(state) {
  if (!state.running) return null;
  if (state.phase === 'game_end') return 'matchEnd';
  if (state.scene === 'CharacterSelectPersistentLevel') return 'agent';
  if (state.scene === 'MainMenu') return 'menu';
  if (state.scene === 'Range') return 'range'; // Music plays; clips work, so they can be tried here.
  if (state.phase === 'shopping') return 'shopping';
  if (state.phase === 'end') return 'roundEnd';
  if (state.phase === 'combat') return state.alive ? 'combat' : 'dead';
  return state.scene === null ? 'menu' : 'agent'; // No data yet, or the map is loading.
}
