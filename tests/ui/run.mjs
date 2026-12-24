/**
 * Plays a short fake match against the real app code in Chromium and checks what the user sees.
 * Usage: node tests/ui/run.mjs [folder for screenshots]
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = new URL('../../app', import.meta.url).pathname;
const shots = process.argv[2];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2' };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1180, height: 760 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.stack));
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('Failed to load resource')) errors.push(m.text()); });

await page.route('http://app/**', async (route) => {
  const path = new URL(route.request().url()).pathname;
  if (/\.mp4$/.test(path)) {
    return process.env.CLIP ? route.fulfill({ body: await readFile(process.env.CLIP), contentType: 'video/webm' }) : route.abort();
  }
  try {
    let body = await readFile(join(root, path));
    // In Overwolf the background page is a separate window that is already running.
    if (path.endsWith('desktop.html')) body = String(body).replace('<script type="module"', '<script type="module" src="../background/background.js"></script><script type="module"');
    return route.fulfill({ body, contentType: TYPES[extname(path)] ?? 'application/octet-stream' });
  } catch { return route.fulfill({ status: 404 }); }
});
await page.addInitScript({ path: new URL('mock-overwolf.js', import.meta.url).pathname });
await page.goto('http://app/windows/desktop/desktop.html');
// This PC refuses app-only sound, as some do: the recorder must find settings that work.
await page.evaluate(() => { mock.rejects = (s) => Boolean(s.settings.audio.game.filtered_capture); });

const shot = async (name) => { if (shots) { await wait(500); await page.screenshot({ path: join(shots, `${name}.png`) }); } };
const game = (fn, arg) => page.evaluate(fn, arg);
const status = () => page.textContent('#status');
const levels = () => game(() => mock.calls.filter((c) => c[0] === 'setLevel').map((c) => c[1]));
const visit = (name) => page.click(`nav [data-page=${name}]`);
const wait = (ms) => page.waitForTimeout(ms);

assert.deepEqual(errors, []);
assert.equal(await status(), 'Waiting for Valorant');
await visit('clips');
assert.ok(await page.isVisible('text=No clips yet'));
await shot('clips-empty');
await visit('music');

// A round: silent in combat, back after death, silent again next round.
await game(() => { mock.game(true); mock.info({ game_info: { scene: 'CharacterSelectPersistentLevel' } }); });
await wait(1700);
assert.equal(await game(() => mock.calls.filter((c) => c[0] === 'turnOn').length), 2, 'tries again with simpler settings');
assert.equal(await game(() => gaboto.recorder.on), true);
assert.equal(await game(() => gaboto.lastError), null, 'a solved failure is not shown as an error');
await game(() => { mock.info({ me: { agent: 'Wushu_PC_C' }, game_info: { scene: 'Ascent' } }); mock.info({ match_info: { round_phase: 'shopping' } }); mock.info({ match_info: { round_phase: 'combat' } }); });
assert.equal(await status(), 'Music muted');
assert.equal((await levels()).at(-1), 0);
await wait(400);
await shot('music-combat');

// An ace becomes one clip.
await page.evaluate(() => gaboto.updateSettings({ clips: { postSeconds: 0.2 } }));
await game(() => { for (let i = 1; i <= 5; i++) { mock.event('kill', i); mock.info({ kill: { kills: i } }); } });
await wait(500);
const clips = () => game(() => gaboto.library.clips.map((c) => ({ tags: c.tags, kills: c.kills, map: c.map, agent: c.agent, title: c.title })));
assert.match(await game(() => gaboto.recorder.report()), /kill 5/);
assert.deepEqual(await clips(), [{ tags: ['Ace'], kills: 5, map: 'Ascent', agent: 'Jett', title: '' }]);
assert.equal(await game(() => mock.calls.some((c) => c[0] === 'window' && c[1] === 'toast')), false, 'no toast during the fight');

await game(() => mock.event('death', 1));
await wait(1150);
assert.equal((await levels()).at(-1), 1);
assert.equal(await status(), 'Music 100%');
await wait(500);
await shot('music-playing');
assert.equal(await page.evaluate(() => document.getAnimations().length), 0, 'nothing keeps moving, so the overlay costs nothing at rest');
assert.equal(await game(() => mock.calls.some((c) => c[0] === 'window' && c[1] === 'toast')), true, 'toast after death');

// Bringing back the volume in Windows, and what the report says about it.
await page.click('#repair');
await wait(3200);
assert.match(await game(() => mock.calls.filter((c) => c[0] === 'restore').at(-1)[1]), /spotify=1/);
assert.match(await game(() => gaboto.report()), /Music: situation dead, .*level 1.*\nWindows mixer: .*spotify/i);

// Hotkeys.
await game(() => mock.press('save_clip'));
await wait(50);
assert.equal((await clips())[0].tags[0], 'Manual');
await game(() => { mock.info({ match_info: { round_phase: 'shopping' } }); mock.info({ match_info: { round_phase: 'combat' } }); });
assert.equal((await levels()).at(-1), 0);
await game(() => mock.press('snooze'));
assert.equal((await levels()).at(-1), 1);
assert.equal(await status(), 'Auto mute snoozed');
await game(() => mock.press('snooze'));
assert.equal((await levels()).at(-1), 0);

// Deathmatch: dying does not touch the music.
const sentBefore = (await levels()).length;
await game(() => mock.info({ match_info: { game_mode: '{"mode":"deathmatch"}' } }));
await game(() => mock.event('death', '2'));
await wait(1200);
assert.equal((await levels()).length, sentBefore, 'the volume stays put');
await game(() => { mock.info({ me: { health: '100' } }); mock.info({ match_info: { game_mode: '{"mode":"bomb"}' } }); });

// Test buttons.
await game(() => mock.info({ match_info: { round_phase: 'shopping' } }));
await page.click('#tests >> text=Mute');
await wait(100);
assert.equal((await levels()).at(-1), 0);
assert.equal(await page.textContent('#test-result'), 'Muted: Spotify, Google Chrome.');
await page.click('#tests >> text=Pause');
await wait(1500);
assert.equal(await page.textContent('#test-result'), 'Paused: Spotify. Only muted: Google Chrome.');
assert.match(await game(() => mock.calls.filter((c) => c[0] === 'setLevel').at(-1)[3]), /spotify:pause/);
await shot('music-test');
await page.click('#tests >> text=Play');
await wait(100);
assert.equal((await levels()).at(-1), 1);
await page.click('#tests >> text=Mute');
await game(() => mock.info({ match_info: { round_phase: 'combat' } }));
assert.equal(await game(() => gaboto.audioTest), null, 'a new phase ends the test');

// The overlay opens over the game and closes with the same hotkey.
await game(() => mock.press('open_app'));
assert.equal(await game(() => mock.calls.filter((c) => c[0] === 'window').at(-1)[1]), 'overlay');
await game(() => mock.press('open_app'));
assert.deepEqual(await game(() => mock.calls.filter((c) => c[0] === 'close').at(-1)), ['close', 'overlay']);

// Controls the user touches.
await page.click('text=Relaxed');
assert.equal((await levels()).at(-1), 0.15);
assert.equal(await page.getAttribute('#presets button:nth-child(3)', 'aria-pressed'), 'true');
await page.locator('.phase input').nth(3).focus();
await page.keyboard.press('ArrowUp');
assert.equal(await game(() => gaboto.settings.mute.levels.combat), 0.2);
await page.selectOption('#apps li:has-text("Google Chrome") select', 'pause');
assert.equal(await game(() => gaboto.settings.mute.apps.chrome), 'pause');
await page.click('#presets >> text=Balanced');

// Library and player.
await game(() => {
  const thumb = (a, b) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 9"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><path fill="url(#g)" d="M0 0h16v9H0z"/></svg>`)}`;
  gaboto.library.update(gaboto.library.clips[1].id, { favorite: true, thumbnail: thumb('#274b52', '#c4684c') });
  gaboto.library.update(gaboto.library.clips[0].id, { thumbnail: thumb('#41345a', '#4e8a8a') });
  gaboto.changed();
});
await visit('clips');
assert.equal(await page.locator('.clip').count(), 2);
await shot('clips');
await page.click('#filters >> text=3K and up');
assert.equal(await page.locator('.clip').count(), 1);
await page.click('.clip');
await wait(500);
await shot('player');
await page.click('#external');
assert.match(await game(() => mock.calls.find((c) => c[0] === 'openVideo')[1]), /^C:\\.*\.mp4$/);
if (process.env.CLIP) {
  await page.locator('#from').fill('3');
  await page.click('#cut');
  await wait(100);
  assert.equal(await page.inputValue('#title'), 'Ace (cut)');
}
await page.fill('#title', 'Clutch on B');
await page.press('#title', 'Tab');
assert.equal(await page.locator('.clip strong').first().textContent(), 'Clutch on B');
const before = (await clips()).length;
await page.click('#delete');
assert.equal((await clips()).length, before, 'delete asks first');
await page.click('#delete');
await wait(50);
assert.equal((await clips()).length, before - 1);

// Deleting several clips at once.
await page.click('#filters >> text=All');
await game(() => {
  for (let i = 0; i < 6; i++) gaboto.library.add({ kind: 'clip', url: `extra-${i}.mp4`, tags: [`Test ${i}`], kills: 1, duration: 20000, favorite: i === 5 });
  gaboto.changed();
});
const total = (await clips()).length;
const chosen = () => page.locator('.clip[aria-pressed="true"]').count();
await page.click('#select-start');
assert.ok(await page.isDisabled('#select-delete'));
await page.click('.clip >> nth=0');
await page.click('.clip >> nth=3', { modifiers: ['Shift'] });
assert.equal(await chosen(), 4, 'shift picks a range');
assert.equal(await page.evaluate(() => document.querySelector('#player').open), false);
await page.click('.clip >> nth=1');
assert.equal(await page.isDisabled('#select-join'), false);
await page.click('#select-delete');
assert.equal(await page.textContent('#select-delete'), 'Really delete 3, including 1 favorite?');
await wait(200);
await shot('select');
assert.equal((await clips()).length, total, 'asks first');
await page.click('.clip >> nth=0');
assert.equal(await page.textContent('#select-delete'), 'Delete', 'a changed choice asks again');
await page.click('#select-delete');
await page.click('#select-delete');
await wait(100);
assert.equal((await clips()).length, total - 2);
assert.ok(await page.isHidden('#select-bar'));
await page.click('#select-start');
await page.click('#select-all');
assert.equal(await chosen(), total - 2);
await page.click('#filters >> text=Favorites');
assert.equal(await chosen(), await page.locator('.clip').count(), 'hidden clips are no longer chosen');
await page.keyboard.press('Escape');
assert.ok(await page.isHidden('#select-bar'));
await page.click('#filters >> text=All');
if (process.env.CLIP) {
  // The joined file is as long as one part here, so it does not count as complete and both parts stay.
  await game(() => { gaboto.library.files.wait = async () => {}; });
  await page.click('#select-start');
  await page.click('.clip >> nth=0');
  await page.click('.clip >> nth=1');
  await page.click('#select-join');
  await page.waitForSelector('#error:not([hidden])');
  assert.match(await page.textContent('#error p'), /could not be joined: the joined clip is not complete/);
  assert.equal((await clips()).length, total - 2);
  await page.click('#dismiss');
}
await game(() => { overwolf.media.videos.deleteVideo = (url, cb) => cb({ success: false, error: 'file in use' }); });
await page.click('#select-start');
await page.click('.clip >> nth=0');
await page.click('#select-delete');
await page.click('#select-delete');
await wait(100);
assert.match(await page.textContent('#error p'), /1 clip could not be deleted: file in use/);
assert.equal((await clips()).length, total - 2);
await page.click('#dismiss');

await visit('recorder');
assert.match(await page.textContent('#rec-detail'), /refused your settings/);
assert.match(await page.textContent('#encoder'), /NVIDIA NVENC HEVC/);
await game(() => { mock.rejects = null; });
await page.selectOption('[data-set="clips.resolution"]', '1080');
await page.click('[data-choice="clips.fps"] >> text=120');
await page.click('text=Include microphone');
await wait(1700);
assert.ok(await page.isVisible('#mic'));
const video = await game(() => mock.calls.filter((c) => c[0] === 'turnOn').at(-1)[1].settings.video);
assert.deepEqual([video.height, video.fps, video.max_kbps], [1080, 120, 37000], 'recorder restarts with the new quality');
await page.click('#report');
await wait(100);
assert.match(await game(() => mock.calls.find((c) => c[0] === 'copy')[1]), /failed to start game recording/);
await shot('recorder');
await visit('settings');
await page.click('#hotkeys .key >> nth=0');
await page.keyboard.press('Control+Shift+K');
const assigned = await game(() => mock.calls.find((c) => c[0] === 'assign')[1]);
assert.deepEqual(assigned, { name: 'save_clip', modifiers: { ctrl: true, alt: false, shift: true }, virtualKey: 75 });
await shot('settings');

// Smallest window: nothing may overflow sideways.
await page.setViewportSize({ width: 980, height: 640 });
for (const name of ['music', 'clips', 'recorder', 'settings']) {
  await visit(name);
  assert.equal(await page.evaluate(() => { const m = document.querySelector('main'); return m.scrollWidth <= m.clientWidth; }), true, `${name} fits`);
  if (name === 'recorder' || name === 'music') await shot(`${name}-small`);
}

// Leaving the match stops the recorder and gives the music back.
await game(() => mock.info({ game_info: { scene: 'MainMenu' } }));
await wait(1200);
assert.equal(await game(() => mock.calls.filter((c) => c[0].startsWith('turn')).at(-1)[0]), 'turnOff');
assert.equal((await levels()).at(-1), 1);
await page.goto('http://app/windows/desktop/desktop.html?window=overlay');
await game(() => mock.game(true));
assert.equal(await page.isVisible('#minimize'), false);
await page.keyboard.press('Escape');
assert.deepEqual(await game(() => mock.calls.filter((c) => c[0] === 'close').at(-1)), ['close', 'w']);
await game(() => mock.game(false));
assert.deepEqual(errors, []);
assert.equal(await status(), 'Waiting for Valorant');
assert.equal(await game(() => gaboto.lastError), null);
assert.deepEqual(errors, []);
// Clips on disk come back when the list was lost.
await page.addInitScript(() => mock.files.add('http://app/Gaboto/VALORANT/VALORANT+12-24-2026+19-19-28-289.mp4'));
await page.evaluate(() => localStorage.clear());
await page.reload();
await visit('clips');
assert.deepEqual(await page.locator('.clip strong').allTextContents(), ['Old clip']);
assert.match(await page.textContent('.clip small'), /24 Dec/);
if (process.env.CLIP) {
  await page.waitForSelector('.thumb canvas');
  assert.equal(await page.locator('.thumb video').count(), 0, 'no video stays open behind the list');
  assert.equal(await page.textContent('.thumb em'), '0:12', 'the length is read from the video');
  await shot('clip-frame');
}
await page.click('.clip');
assert.equal(await page.inputValue('#title'), 'Old clip');
await game(() => gaboto.library.update(gaboto.library.clips[0].id, { url: 'overwolf://media/replays/Gaboto/VALORANT/a+b.mp4', path: undefined }));
await page.click('#external');
await wait(50);
assert.equal(await game(() => mock.calls.filter((c) => c[0] === 'openVideo').at(-1)[1]), 'D:\\Videos\\Overwolf\\Gaboto\\VALORANT\\a b.mp4');
await page.click('#player-close');
await wait(50);
assert.ok(await page.isVisible('nav'), 'the page comes back');

await browser.close();
console.log('UI checks passed');
