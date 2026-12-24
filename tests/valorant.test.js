import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyEvent, applyInfo, initialState, musicSituationOf, situationOf } from '../app/js/valorant.js';

const info = (state, ...updates) => updates.reduce(applyInfo, state);
const live = () => ({ ...initialState(), running: true });

test('situations through a match', () => {
  let s = live();
  assert.equal(situationOf(initialState()), null);
  assert.equal(situationOf(s), 'menu');
  s = info(s, { game_info: { scene: 'CharacterSelectPersistentLevel' } });
  assert.equal(situationOf(s), 'agent');
  s = info(s, { game_info: { scene: 'Ascent' } }, { match_info: { round_phase: 'shopping' } });
  assert.equal(situationOf(s), 'shopping');
  s = info(s, { match_info: { round_phase: 'combat' } });
  assert.equal(situationOf(s), 'combat');
  s = applyEvent(s, { name: 'death', data: 1 });
  assert.equal(situationOf(s), 'dead');
  s = info(s, { me: { health: '50' } });
  assert.equal(situationOf(s), 'combat', 'revived');
  s = info(s, { match_info: { round_phase: 'end' } });
  assert.equal(situationOf(s), 'roundEnd');
  s = info(s, { match_info: { round_phase: 'game_end' } });
  assert.equal(situationOf(s), 'matchEnd');
  s = info(s, { game_info: { scene: 'MainMenu' } });
  assert.equal(situationOf(s), 'menu');
});

test('a new round means alive again', () => {
  let s = applyEvent(info(live(), { game_info: { scene: 'Triad' }, match_info: { round_phase: 'combat' } }), { name: 'death', data: 1 });
  s = info(s, { match_info: { round_phase: 'shopping' } }, { match_info: { round_phase: 'combat' } });
  assert.equal(situationOf(s), 'combat');
});

test('the kill event and the kill info update count one kill once', () => {
  let s = applyEvent(live(), { name: 'kill', data: '1' });
  s = info(s, { kill: { kills: 1 } });
  assert.equal(s.kills, 1);
});

test('reads values that arrive as JSON text', () => {
  const s = info(live(), { match_info: { score: '{"won":9,"lost":2}', game_mode: '{"mode":"deathmatch","custom":false}' } });
  assert.deepEqual(s.score, { won: 9, lost: 2 });
  assert.equal(s.respawns, true);
});

test('in deathmatch a kill means you are alive again', () => {
  let s = info(live(), { game_info: { scene: 'Ascent' }, match_info: { game_mode: '{"mode":"deathmatch"}', round_phase: 'combat' } });
  s = applyEvent(s, { name: 'death', data: 1 });
  assert.equal(situationOf(s), 'dead');
  s = applyEvent(s, { name: 'kill', data: 1 });
  assert.equal(situationOf(s), 'combat');
});

const dieAndReturn = (s) => info(applyEvent(s, { name: 'death', data: 1 }), { me: { health: '0' } }, { me: { health: '100' } });

test('music stays level through deaths in every respawn mode', () => {
  for (const mode of ['deathmatch', 'Team deathmatch', 'team_deathmatch', 'escalation', 'hurm']) {
    const s = info(live(), { game_info: { scene: 'Ascent' }, match_info: { game_mode: JSON.stringify({ mode }), round_phase: 'combat' } });
    const dead = applyEvent(s, { name: 'death', data: 1 });
    assert.equal(situationOf(dead), 'dead');
    assert.equal(musicSituationOf(dead), 'combat', mode);
  }
  const bomb = info(live(), { game_info: { scene: 'Ascent' }, match_info: { game_mode: '{"mode":"bomb"}', round_phase: 'combat' } });
  assert.equal(musicSituationOf(applyEvent(bomb, { name: 'death', data: 1 })), 'dead');
});

test('a respawn mode without a known name is recognised by coming back twice', () => {
  let s = info(live(), { game_info: { scene: 'Ascent' }, match_info: { round_phase: 'combat' } });
  s = dieAndReturn(s);
  assert.equal(s.respawns, false, 'once can be a revive');
  s = dieAndReturn(s);
  assert.equal(musicSituationOf(applyEvent(s, { name: 'death', data: 3 })), 'combat');
  s = info(s, { game_info: { scene: 'MainMenu' } });
  assert.equal(s.respawns, false, 'the next match starts afresh');
});
