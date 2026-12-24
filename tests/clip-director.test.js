import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ClipDirector } from '../app/js/clip-director.js';
import { DEFAULTS, merge } from '../app/js/settings.js';
import { FakeClock } from './fake-clock.js';

function setup(patch = {}) {
  const clock = new FakeClock();
  const log = [];
  const fits = [];
  const recorder = {
    grab: (past, clip) => log.push(['grab', clock.time, past, clip.tags.join('+'), clip.kills]) && fits.push([clip.streak, clip.fit]),
  };
  return { clock, log, fits, director: new ClipDirector(recorder, merge(DEFAULTS.clips, patch), clock.env) };
}

test('one kill is not enough by default', () => {
  const { clock, log, director } = setup();
  director.kill();
  clock.advance(60000);
  assert.deepEqual(log, []);
});

test('a 3K becomes one clip that reaches back before the first kill', () => {
  const { clock, log, director } = setup();
  clock.advance(100000);
  director.kill();
  clock.advance(5000);
  director.kill();
  clock.advance(3000);
  director.kill();
  clock.advance(10000);
  assert.deepEqual(log, [['grab', 112000, 20000, '3K', 3]]);
});

test('five kills is an ace', () => {
  const { clock, log, director } = setup();
  for (let i = 0; i < 5; i++) { director.kill(); clock.advance(1000); }
  clock.advance(10000);
  assert.equal(log.at(-1)[3], 'Ace');
});

test('kills from different rounds do not add up', () => {
  const { clock, log, director } = setup();
  director.kill();
  director.newRound();
  director.kill();
  clock.advance(10000);
  assert.deepEqual(log, []);
});

test('never asks for more past video than Overwolf keeps', () => {
  const { clock, log, director } = setup();
  director.kill();
  clock.advance(70000);
  director.kill();
  clock.advance(10000);
  assert.equal(log[0][2], 40000);
});

test('in deathmatch, kills far apart are separate streaks', () => {
  const { clock, log, director } = setup();
  for (let i = 0; i < 4; i++) { director.kill(true); clock.advance(15000); }
  assert.deepEqual(log, []);
});

test('the hotkey saves the chosen length at once', () => {
  const { log, director } = setup({ pastSeconds: 15 });
  director.manual();
  assert.deepEqual(log, [['grab', 0, 15000, 'Manual', 0]]);
});

test('the hotkey during an automatic clip only tags it', () => {
  const { clock, log, director } = setup({ minKills: 1 });
  director.kill();
  director.manual();
  clock.advance(10000);
  assert.deepEqual(log, [['grab', 4000, 12000, 'Kill+Manual', 1]]);
});

test('a long streak becomes several clips that do not overlap', () => {
  const { clock, log, director } = setup({ minKills: 1 });
  clock.advance(100000);
  for (let i = 0; i < 20; i++) { director.kill(true); clock.advance(3000); }
  clock.advance(10000);
  assert.equal(log.length, 2);
  assert.deepEqual([log[0][1], log[0][2]], [132000, 40000]);
  assert.ok(log[1][1] - log[1][2] >= 132000);
});

test('a last kill after a pause gives one clip with the whole ace', () => {
  const { clock, log, fits, director } = setup();
  clock.advance(100000);
  for (let i = 0; i < 4; i++) { director.kill(); clock.advance(2000); }
  clock.advance(10000); // The 4K has been saved by now.
  director.kill();
  clock.advance(10000);
  assert.deepEqual(log, [['grab', 110000, 18000, '4K', 4], ['grab', 122000, 30000, 'Ace', 5]]);
  assert.equal(fits[0][0], fits[1][0]);
  assert.deepEqual(fits.map((f) => f[1]), ['whole', 'whole']);
});

test('an ace longer than the buffer goes on where the last clip ended', () => {
  const { clock, log, fits, director } = setup();
  clock.advance(100000);
  for (let i = 0; i < 4; i++) { director.kill(); clock.advance(2000); }
  clock.advance(32000);
  director.kill();
  clock.advance(10000);
  assert.deepEqual(log[1], ['grab', 144000, 33000, 'Ace', 5]);
  assert.deepEqual(fits.map((f) => f[1]), ['whole', 'next']);
});

test('kills of the next round are a clip of their own', () => {
  const { clock, fits, director } = setup();
  for (let round = 0; round < 2; round++) { director.newRound(); director.kill(); director.kill(); clock.advance(10000); }
  assert.notEqual(fits[0][0], fits[1][0]);
});
