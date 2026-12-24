import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MuteEngine } from '../app/js/mute-engine.js';
import { DEFAULTS, merge } from '../app/js/settings.js';
import { FakeClock } from './fake-clock.js';

function setup(patch = {}) {
  const clock = new FakeClock();
  const sent = [];
  const settings = merge(DEFAULTS.mute, patch);
  const engine = new MuteEngine({ setLevel: (level, fade) => sent.push([level, fade]) }, settings, clock.env);
  return { clock, sent, settings, engine };
}

test('a normal round: silent in combat, back in the buy phase', () => {
  const { clock, sent, engine } = setup();
  engine.setSituation('shopping');
  assert.deepEqual(sent, []);
  engine.setSituation('combat');
  assert.deepEqual(sent, [[0, 400]]);
  engine.setSituation('dead');
  assert.equal(sent.length, 1, 'music waits after death');
  clock.advance(1000);
  assert.deepEqual(sent[1], [1, 1200]);
});

test('a quick revive cancels the return of the music', () => {
  const { clock, sent, engine } = setup();
  engine.setSituation('combat');
  engine.setSituation('dead');
  clock.advance(500);
  engine.setSituation('combat');
  clock.advance(5000);
  assert.deepEqual(sent, [[0, 400]]);
});

test('turning auto mute off brings the music back at once', () => {
  const { sent, engine, settings } = setup();
  engine.setSituation('combat');
  engine.setSettings({ ...settings, enabled: false });
  assert.deepEqual(sent.at(-1), [1, 1200]);
});

test('snooze plays music in combat, then silences it again', () => {
  const { clock, sent, engine } = setup();
  engine.setSituation('combat');
  engine.snooze(5);
  assert.equal(sent.at(-1)[0], 1);
  clock.advance(5 * 60000);
  assert.equal(sent.at(-1)[0], 0);
  assert.equal(engine.snoozed, false);
});

test('closing the game brings the music back without waiting', () => {
  const { sent, engine } = setup();
  engine.setSituation('combat');
  engine.setSituation(null);
  assert.equal(sent.at(-1)[0], 1);
});
