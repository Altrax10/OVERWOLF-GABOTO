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

const shot = (name) => (shots ? page.screenshot({ path: join(shots, `${name}.png`) }) : null);
const game = (fn, arg) => page.evaluate(fn, arg);
const status = () => page.textContent('#status');
const levels = () => game(() => mock.calls.filter((c) => c[0] === 'setLevel').map((c) => c[1]));
const visit = (name) => page.click(`nav [data-page=${name}]`);
const wait = (ms) => page.waitForTimeout(ms);

assert.deepEqual(errors, []);
assert.equal(await status(), 'Siap menunggu Valorant');
await visit('clips');
assert.ok(await page.isVisible('text=Belum ada klip'));
await shot('clips-empty');
await visit('music');

// A round: silent in combat, back after death, silent again next round.
await game(() => { mock.game(true); mock.info({ game_info: { scene: 'CharacterSelectPersistentLevel' } }); });
await wait(50);
assert.equal(await game(() => mock.calls.some((c) => c[0] === 'turnOn')), true, 'buffer starts at agent select');
await game(() => { mock.info({ me: { agent: 'Wushu_PC_C' }, game_info: { scene: 'Ascent' } }); mock.info({ match_info: { round_phase: 'shopping' } }); mock.info({ match_info: { round_phase: 'combat' } }); });
assert.equal(await status(), 'Musik diam');
assert.equal((await levels()).at(-1), 0);
await wait(400);
await shot('music-combat');

// An ace becomes one clip.
await page.evaluate(() => amm.updateSettings({ clips: { postSeconds: 0.2 } }));
await game(() => { for (let i = 1; i <= 5; i++) { mock.event('kill', i); mock.info({ kill: { kills: i } }); } });
await wait(500);
const clips = () => game(() => amm.library.clips.map((c) => ({ tags: c.tags, kills: c.kills, map: c.map, agent: c.agent, title: c.title })));
assert.deepEqual(await clips(), [{ tags: ['Ace'], kills: 5, map: 'Ascent', agent: 'Jett', title: '' }]);
assert.equal(await game(() => mock.calls.some((c) => c[0] === 'window' && c[1] === 'toast')), false, 'no toast during the fight');

await game(() => mock.event('death', 1));
await wait(1150);
assert.equal((await levels()).at(-1), 1);
assert.equal(await status(), 'Musik 100%');
assert.equal(await game(() => mock.calls.some((c) => c[0] === 'window' && c[1] === 'toast')), true, 'toast after death');

// Hotkeys.
await game(() => mock.press('save_clip'));
await wait(50);
assert.equal((await clips())[0].tags[0], 'Manual');
await game(() => { mock.info({ match_info: { round_phase: 'shopping' } }); mock.info({ match_info: { round_phase: 'combat' } }); });
assert.equal((await levels()).at(-1), 0);
await game(() => mock.press('snooze'));
assert.equal((await levels()).at(-1), 1);
assert.equal(await status(), 'Auto mute ditunda');
await game(() => mock.press('snooze'));
assert.equal((await levels()).at(-1), 0);

// Controls the user touches.
await page.click('text=Santai');
assert.equal((await levels()).at(-1), 0.15);
assert.equal(await page.getAttribute('#presets button:nth-child(3)', 'aria-pressed'), 'true');
await page.locator('.phase input').nth(3).focus();
await page.keyboard.press('ArrowUp');
assert.equal(await game(() => amm.settings.mute.levels.combat), 0.2);
await page.selectOption('#apps li:has-text("Google Chrome") select', 'pause');
assert.equal(await game(() => amm.settings.mute.apps.chrome), 'pause');
await page.click('text=Seimbang >> nth=0');

// Library and player.
await game(() => {
  const thumb = (a, b) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 9"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><path fill="url(#g)" d="M0 0h16v9H0z"/></svg>`)}`;
  amm.library.update(amm.library.clips[1].id, { favorite: true, thumbnail: thumb('#274b52', '#c4684c') });
  amm.library.update(amm.library.clips[0].id, { thumbnail: thumb('#41345a', '#4e8a8a') });
  amm.changed();
});
await visit('clips');
assert.equal(await page.locator('.clip').count(), 2);
await shot('clips');
await page.click('#filters >> text=3K ke atas');
assert.equal(await page.locator('.clip').count(), 1);
await page.click('.clip');
await wait(500);
await shot('player');
if (process.env.CLIP) {
  await page.locator('#from').fill('3');
  await page.click('#cut');
  await wait(100);
  assert.equal(await page.inputValue('#title'), 'Ace (potongan)');
}
await page.fill('#title', 'Clutch di B');
await page.press('#title', 'Tab');
assert.equal(await page.locator('.clip strong').first().textContent(), 'Clutch di B');
const before = (await clips()).length;
await page.click('#delete');
assert.equal((await clips()).length, before, 'delete asks first');
await page.click('#delete');
await wait(50);
assert.equal((await clips()).length, before - 1);

await visit('recorder');
await page.click('[data-choice="clips.quality"] >> text=Seimbang');
await wait(50);
const video = await game(() => mock.calls.filter((c) => c[0] === 'turnOn').at(-1)[1].settings.video);
assert.equal(video.height, 1080, 'recorder restarts with the new quality');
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
await game(() => mock.game(false));
assert.deepEqual(errors, []);
assert.equal(await status(), 'Siap menunggu Valorant');
assert.equal(await game(() => amm.lastError), null);
assert.deepEqual(errors, []);
await browser.close();
console.log('UI checks passed');
