import { RESOLUTIONS, STEPS, bitrateMbps } from '../../js/recorder.js';
import { PRESETS } from '../../js/settings.js';

const app = overwolf.windows.getMainWindow().gaboto;
const $ = (selector) => document.querySelector(selector);

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null));
  return node;
}

// Formatting -----------------------------------------------------------------------------

const decimal = (value, digits = 1) => value.toLocaleString('en-GB', { maximumFractionDigits: digits });
const UNITS = {
  ms: (v) => (v === 0 ? 'instant' : `${decimal(v / 1000, 2)} s`),
  s: (v) => `${v} s`,
  min: (v) => `${v} min`,
  gb: (v) => `${v} GB`,
  percent: (v) => `${v}%`,
  mbps: (v) => (v === 0 ? `auto (${bitrateMbps({ ...app.settings.clips, bitrate: 0 }, app.gameSize)} Mbps)` : `${v} Mbps`),
};
const clock = (ms) => {
  const s = Math.max(0, Math.round((ms ?? 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const when = (time) => new Date(time).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// Settings controls ----------------------------------------------------------------------

const read = (path) => path.split('.').reduce((value, key) => value[key], app.settings);
const write = (path, value) => app.updateSettings(path.split('.').reduceRight((inner, key) => ({ [key]: inner }), value));

function paintRange(input) {
  const share = (input.value - input.min) / (input.max - input.min);
  input.style.setProperty('--fill', `${share * 100}%`);
  const output = input.parentElement.querySelector('output');
  if (output) output.textContent = UNITS[input.dataset.unit](Number(input.value));
}

for (const input of document.querySelectorAll('[data-set]')) {
  if (input.type === 'checkbox') input.addEventListener('change', () => write(input.dataset.set, input.checked));
  else if (input.tagName === 'SELECT') input.addEventListener('change', () => write(input.dataset.set, input.value));
  else {
    input.addEventListener('input', () => paintRange(input));
    input.addEventListener('change', () => write(input.dataset.set, Number(input.value)));
  }
}
for (const group of document.querySelectorAll('[data-choice]')) {
  group.addEventListener('click', (e) => {
    if (e.target.value === undefined || e.target === group) return;
    const number = Number(e.target.value);
    write(group.dataset.choice, Number.isNaN(number) ? e.target.value : number);
  });
}

function renderControls() {
  for (const input of document.querySelectorAll('[data-set]')) {
    if (input.type === 'checkbox') input.checked = read(input.dataset.set);
    else if (input.tagName === 'SELECT') input.value = read(input.dataset.set);
    else if (document.activeElement !== input || !input.matches(':active')) { input.value = read(input.dataset.set); paintRange(input); }
  }
  for (const group of document.querySelectorAll('[data-choice]')) {
    for (const button of group.children) button.setAttribute('aria-pressed', button.value === String(read(group.dataset.choice)));
  }
  for (const row of document.querySelectorAll('[data-needs]')) row.hidden = !read(row.dataset.needs);
}

// Music ----------------------------------------------------------------------------------

const PHASES = {
  menu: 'Menu', agent: 'Agent select', shopping: 'Buy phase', combat: 'Fighting', dead: 'Dead', roundEnd: 'Round over', matchEnd: 'Match over',
};
const BARS = [38, 62, 84, 55, 100, 72, 90, 48, 66];

for (let i = 0; i < 48; i++) {
  const bar = el('i');
  // Two repeats of different length, so the wave does not look stamped.
  bar.style.setProperty('--h', Math.round((BARS[i % BARS.length] + BARS[(i * 5) % 7]) / 2));
  $('#wave').append(bar);
}

const columns = Object.entries(PHASES).map(([key, name]) => {
  const input = el('input', { type: 'range', min: 0, max: 100, step: 5 });
  input.setAttribute('aria-label', `Music volume: ${name}`);
  const value = el('b');
  const node = el('div', { className: 'phase' }, el('div', { className: 'fader' }, el('i')), value, el('span', { textContent: name }), input);
  const paint = (percent) => {
    node.style.setProperty('--level', percent / 100);
    node.classList.toggle('silent', percent === 0);
    value.textContent = percent === 0 ? 'Silent' : `${percent}%`;
    input.setAttribute('aria-valuetext', value.textContent);
  };
  input.addEventListener('input', () => paint(Number(input.value)));
  input.addEventListener('change', () => app.updateSettings({ mute: { levels: { [key]: input.value / 100 } } }));
  $('#mixer').append(node);
  return { key, node, input, paint };
});

const presetButtons = Object.values(PRESETS).map((preset) => {
  const button = el('button', { textContent: preset.name, onclick: () => app.updateSettings({ mute: { levels: preset.levels } }) });
  $('#presets').append(button);
  return { preset, button };
});

$('#repair').onclick = async (e) => {
  await app.repairVolumes();
  e.target.textContent = 'Volume reset';
  setTimeout(() => { e.target.textContent = 'Reset volume to 100%'; }, 2000);
};

$('#snooze').onclick = () => app.mute.snooze(app.mute.snoozed ? 0 : app.settings.mute.snoozeMinutes);

function renderMusic() {
  const { mute, state, musicSituation: situation, settings } = app;
  const where = PHASES[situation] ?? 'Range';
  $('#game').classList.toggle('live', state.running);
  $('#game').textContent = !state.running ? 'Valorant is not running' : app.eventsReady ? `Valorant: ${where}` : 'Valorant: waiting for game data';

  let title; let detail;
  if (!settings.mute.enabled) { title = 'Auto mute is off'; detail = 'Your music is left alone until you turn it back on.'; }
  else if (mute.snoozed) { title = 'Auto mute snoozed'; detail = `Back on at ${new Date(mute.snoozedUntil).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.`; }
  else if (!state.running) { title = 'Waiting for Valorant'; detail = 'Your music plays as usual. Control starts when the game opens.'; }
  else if (mute.level === 0) { title = 'Music muted'; detail = `Current phase: ${where}.`; }
  else { title = `Music ${Math.round(mute.level * 100)}%`; detail = `Current phase: ${where}.`; }
  const working = settings.mute.enabled && !mute.snoozed;
  document.body.dataset.state = $('#hero').dataset.state = !working ? 'off' : state.running && mute.level === 0 ? 'silent' : 'playing';
  $('#wave').style.setProperty('--level', working && state.running ? mute.level : 1);
  $('#status').textContent = title;
  $('#status-detail').textContent = detail;
  $('#snooze').textContent = mute.snoozed ? 'Resume' : `Snooze ${settings.mute.snoozeMinutes} min`;
  $('#snooze').disabled = !settings.mute.enabled;

  for (const { key, node, input, paint } of columns) {
    node.classList.toggle('live', key === situation);
    if (input.matches(':active')) continue;
    const percent = Math.round(settings.mute.levels[key] * 100);
    input.value = percent;
    paint(percent);
  }
  for (const { preset, button } of presetButtons) {
    button.setAttribute('aria-pressed', Object.entries(preset.levels).every(([k, v]) => settings.mute.levels[k] === v));
  }
}

const APP_NAMES = {
  spotify: 'Spotify', chrome: 'Google Chrome', msedge: 'Microsoft Edge', firefox: 'Firefox', brave: 'Brave', opera: 'Opera',
  vivaldi: 'Vivaldi', arc: 'Arc', applemusic: 'Apple Music', itunes: 'iTunes', vlc: 'VLC', musicbee: 'MusicBee',
  foobar2000: 'foobar2000', aimp: 'AIMP', tidal: 'TIDAL', deezer: 'Deezer', discord: 'Discord',
};
const ALWAYS_SHOWN = ['spotify', 'chrome', 'msedge'];
const NEVER_SHOWN = /^(valorant|overwolf|ow-obs|riotclient)/;
let mixerApps = [];

async function refreshApps() {
  if ($('[data-view=music]').hidden || player.open) return;
  mixerApps = await app.audio.listApps();
  renderApps();
}

function renderApps() {
  const list = $('#apps');
  if (list.contains(document.activeElement)) return; // Do not close an open menu.
  const live = new Map(mixerApps.map((a) => [a.process, a]));
  const names = [...new Set([...live.keys(), ...ALWAYS_SHOWN])].filter((n) => !NEVER_SHOWN.test(n));
  names.sort((a, b) => (live.get(b)?.active ?? false) - (live.get(a)?.active ?? false) || a.localeCompare(b));
  list.replaceChildren(...names.map((name) => {
    const label = APP_NAMES[name] ?? name;
    const select = el('select', {}, ...[['mute', 'Mute'], ['pause', 'Pause'], ['off', 'Leave alone']].map(([value, text]) => el('option', { value, textContent: text })));
    select.value = app.settings.mute.apps[name] ?? 'off';
    select.setAttribute('aria-label', label);
    select.onchange = () => { app.updateSettings({ mute: { apps: { [name]: select.value } } }); select.blur(); };
    return el('li', {}, el('span', { textContent: label }), live.get(name)?.active ? el('small', { textContent: 'playing now' }) : null, select);
  }));
}

const names = (list) => list.map((a) => APP_NAMES[a] ?? a).join(', ');

for (const button of $('#tests').children) button.onclick = () => app.testAudio(button.value);

function renderTest() {
  const test = app.audioTest;
  for (const button of $('#tests').children) button.setAttribute('aria-pressed', test?.mode === button.value && test.mode !== 'play');
  const parts = [];
  if (!test) parts.push('Hear the result without joining a match. Your music comes back after 20 seconds.');
  else if (test.text) parts.push(test.text);
  else {
    if (test.paused.length) parts.push(`Paused: ${names(test.paused)}.`);
    if (test.silent.length) parts.push(test.mode === 'pause' ? `Only muted: ${names(test.silent)}.` : `Muted: ${names(test.silent)}.`);
  }
  $('#test-result').textContent = parts.join(' ');
}

// Clips ----------------------------------------------------------------------------------

const FILTERS = {
  all: ['All', () => true],
  favorite: ['Favorites', (c) => c.favorite],
  multi: ['3K and up', (c) => c.kills >= 3],
  manual: ['Manual', (c) => c.tags.includes('Manual')],
  match: ['Match', (c) => c.kind === 'match'],
  image: ['Screenshot', (c) => c.kind === 'image'],
};
const STAR = '<svg viewBox="0 0 20 20"><path d="M10 2l2.4 5.2 5.600.700-4.200 3.900 1.200 5.600L10 14.600l-5 2.800 1.200-5.600L2 7.900l5.600-.700z"/></svg>';
let filter = 'all';
let drawnClips = null;
/** The ids of the chosen clips, or null while clicking a clip plays it. */
let selected = null;
let lastPicked = null;
let deleting = false;

for (const [key, [name]] of Object.entries(FILTERS)) {
  $('#filters').append(el('button', { textContent: name, value: key, onclick: () => { filter = key; renderClips(); renderSelection(); } }));
}

$('#save-now').onclick = () => app.saveClipNow();

/** Pictures taken from the videos themselves, for clips without one from Overwolf: clip id to a promise. */
const frames = new Map();
let frameQueue = Promise.resolve();
/** Taking frames waits for this, so that the clip being watched has the video chip to itself. */
let playerClosed = Promise.resolve();
let notifyClosed = null;

/** Reads one frame as a small still. The video is let go at once: every open one keeps a decoder busy. */
async function takeFrame(clip) {
  const source = el('video', { muted: true, preload: 'auto', src: clip.url });
  const happens = (event) => new Promise((resolve, reject) => {
    source.addEventListener(event, resolve, { once: true });
    source.addEventListener('error', () => reject(new Error('video cannot be read')), { once: true });
    setTimeout(() => reject(new Error('took too long')), 8000);
  });
  try {
    await happens('loadedmetadata');
    if (!clip.duration && Number.isFinite(source.duration)) app.library.update(clip.id, { duration: source.duration * 1000 });
    const seeked = happens('seeked');
    source.currentTime = Math.min(1, source.duration / 2 || 0);
    await seeked;
    const canvas = el('canvas', { width: 640, height: 360 });
    canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas;
  } catch (error) {
    app.recorder.noteGame(`clip picture failed: ${error.message} ${clip.url}`);
    return null;
  } finally { letGo(source); }
}

/** Windows cannot delete a file while a video element holds it. */
function letGo(source) {
  source.removeAttribute('src');
  source.load();
}

/** A frame still being read holds the file, and Windows cannot delete it then. */
async function forgetFrame(id) {
  await frames.get(id);
  frames.delete(id);
}

/** Only clips on screen get a frame, one after the other, so opening a long list stays light. */
const frameWatcher = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting) continue;
    frameWatcher.unobserve(target);
    const { id } = target.closest('.clip').dataset;
    const clip = app.library.clips.find((c) => c.id === id);
    if (!clip) continue;
    if (!frames.has(id)) frames.set(id, frameQueue = frameQueue.then(() => playerClosed).then(() => takeFrame(clip)));
    frames.get(id).then((picture) => {
      if (picture) target.append(picture);
      else frames.delete(id); // The file may just have got another name.
      if (clip.duration && !target.querySelector('em')) target.append(el('em', { textContent: clock(clip.duration) }));
    });
  }
});

const clipTitle = (clip) => clip.title || clip.tags.join(', ');

function renderClips() {
  for (const button of $('#filters').children) button.setAttribute('aria-pressed', button.value === filter);
  const signature = filter + JSON.stringify(app.library.clips);
  if (signature === drawnClips) return;
  drawnClips = signature;

  const clips = app.library.clips.filter(FILTERS[filter][1]);
  frameWatcher.disconnect();
  $('#clips').replaceChildren(...clips.map((clip) => {
    const thumb = el('div', { className: 'thumb' }, clip.map ?? 'Valorant', el('i'));
    const useFrame = () => { if (clip.kind !== 'image') frameWatcher.observe(thumb); };
    if (clip.thumbnail) thumb.append(el('img', { src: clip.thumbnail, alt: '', loading: 'lazy', onerror: (e) => { e.target.remove(); useFrame(); } }));
    else useFrame();
    if (clip.duration) thumb.append(el('em', { textContent: clock(clip.duration) }));
    if (clip.favorite) thumb.append(el('u', { innerHTML: STAR }));
    const button = el('button', { className: 'clip', onclick: (e) => (selected ? pick(clip.id, e.shiftKey) : openPlayer(clip.id)) },
      thumb, el('strong', { textContent: clipTitle(clip) }),
      el('small', { textContent: [clip.agent, clip.map, when(clip.createdAt)].filter(Boolean).join(' · ') }));
    button.dataset.id = clip.id;
    return button;
  }));
  const none = app.library.clips.length === 0;
  $('#clips-empty').hidden = clips.length > 0;
  $('#clips-empty h2').textContent = none ? 'No clips yet' : 'No clips here';
  $('#clips-empty p').textContent = none
    ? 'Play a match, or enter the Range and press the save clip hotkey to try it.'
    : 'Choose All to see your other clips.';
  renderSelection();
  refreshStorage();
}

// Choosing several clips to delete at once.

const shownIds = () => [...$('#clips').children].map((button) => button.dataset.id);

function pick(id, range) {
  if (deleting) return;
  const ids = shownIds();
  const add = !selected.has(id);
  const from = range && ids.includes(lastPicked) ? ids.indexOf(lastPicked) : ids.indexOf(id);
  const [first, last] = [from, ids.indexOf(id)].sort((a, b) => a - b);
  for (const each of ids.slice(first, last + 1)) selected[add ? 'add' : 'delete'](each);
  lastPicked = id;
  renderSelection();
}

function selectClips(on) {
  if (deleting) return;
  selected = on ? new Set() : null;
  lastPicked = null;
  renderSelection();
}

/** Every change of the choice also takes back a first press on delete. */
function renderSelection() {
  const ids = shownIds();
  // Only what is on screen can be chosen, so nothing out of sight gets deleted.
  if (selected) selected = new Set(ids.filter((id) => selected.has(id)));
  $('#clips').classList.toggle('selecting', selected !== null);
  for (const button of $('#clips').children) {
    if (selected) button.setAttribute('aria-pressed', selected.has(button.dataset.id));
    else button.removeAttribute('aria-pressed');
  }
  $('#select-start').hidden = selected !== null || ids.length === 0;
  $('#select-bar').hidden = selected === null;
  if (!selected || deleting) return;
  const count = selected.size;
  $('#select-count').textContent = count ? `${count} selected` : 'Click the clips you want to delete';
  $('#select-all').textContent = count > 0 && count === ids.length ? 'Clear selection' : 'Select all';
  $('#select-delete').classList.remove('sure');
  $('#select-delete').textContent = 'Delete';
  $('#select-delete').disabled = count === 0;
  $('#select-join').disabled = count < 2;
}

$('#select-start').onclick = () => selectClips(true);
$('#select-end').onclick = () => selectClips(false);
$('#select-all').onclick = () => {
  if (deleting) return;
  const ids = shownIds();
  selected = new Set(selected.size === ids.length ? [] : ids);
  renderSelection();
};
$('#select-join').onclick = async () => {
  if (deleting) return;
  deleting = true;
  const buttons = [...$('#select-bar').querySelectorAll('button')];
  for (const button of buttons) button.disabled = true;
  $('#select-join').textContent = 'Joining...';
  const result = await app.library.join([...selected]);
  deleting = false;
  $('#select-join').textContent = 'Join';
  for (const button of buttons) button.disabled = false;
  selectClips(false);
  app.changed();
  app.tidyNames();
  if (!result.success) app.fail(`Clips could not be joined: ${result.error}`);
};

$('#select-delete').onclick = async () => {
  if (deleting) return;
  const button = $('#select-delete');
  if (!button.classList.contains('sure')) {
    const favorites = app.library.clips.filter((c) => selected.has(c.id) && c.favorite).length;
    button.classList.add('sure');
    button.textContent = `Really delete ${selected.size}${favorites ? `, including ${favorites} favorite${favorites > 1 ? 's' : ''}` : ''}?`;
    return;
  }
  deleting = true;
  button.disabled = $('#select-all').disabled = $('#select-end').disabled = true;
  const ids = [...selected];
  let failed = 0;
  let reason = '';
  for (const [i, id] of ids.entries()) {
    button.textContent = `Deleting ${i + 1} of ${ids.length}...`;
    await forgetFrame(id);
    const result = await app.library.remove(id);
    if (!result.success) { failed++; reason = result.error; }
  }
  deleting = false;
  $('#select-all').disabled = $('#select-end').disabled = false;
  selectClips(false);
  app.changed();
  if (failed) app.fail(`${failed} clip${failed > 1 ? 's' : ''} could not be deleted: ${reason}`);
};
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !selected || player.open) return;
  e.stopImmediatePropagation(); // Otherwise Escape also closes the overlay.
  selectClips(false);
});

async function refreshStorage() {
  const used = await app.library.usedGb();
  $('#storage').textContent = `${decimal(used)} of ${app.settings.clips.maxGb} GB used`;
}

// Player ---------------------------------------------------------------------------------

const player = $('#player');
const video = $('#video');
let openClip = null;

const findClip = () => app.library.clips.find((c) => c.id === openClip);

function openPlayer(id) {
  openClip = id;
  app.library.watching = id;
  const clip = findClip();
  const image = clip.kind === 'image';
  video.hidden = $('#trim').hidden = $('#external').hidden = image;
  $('#still').hidden = !image;
  if (image) $('#still').src = clip.url;
  else {
    video.src = clip.url;
    setTrimLength((clip.duration ?? 0) / 1000);
    video.play().catch(() => {});
  }
  $('#title').value = clipTitle(clip);
  $('#delete').classList.remove('sure');
  $('#delete').textContent = image ? 'Remove from list' : 'Delete';
  renderFavorite();
  if (!player.open) {
    playerClosed = new Promise((resolve) => { notifyClosed = resolve; });
    document.body.classList.add('watching');
    player.showModal();
  }
}

function setTrimLength(seconds) {
  $('#from').max = $('#to').max = seconds;
  $('#from').value = 0;
  $('#to').value = seconds;
  paintTrim();
}

function paintTrim() {
  const from = Number($('#from').value); const to = Number($('#to').value); const max = Number($('#to').max) || 1;
  const bar = $('.track i');
  bar.style.left = `${from / max * 100}%`;
  bar.style.right = `${100 - to / max * 100}%`;
  $('#trim-text').textContent = `${clock(from * 1000)} to ${clock(to * 1000)}`;
  $('#cut').disabled = to - from < 1 || (from === 0 && to === Number($('#to').max));
}

const renderFavorite = () => { $('#favorite').textContent = findClip().favorite ? 'Remove favorite' : 'Add to favorites'; };

// The file knows its own length better than the saved entry does.
video.addEventListener('loadedmetadata', () => {
  app.recorder.noteGame(`clip played ${video.videoWidth}x${video.videoHeight}`);
  if (!Number.isFinite(video.duration)) return;
  setTrimLength(video.duration);
  if (!findClip().duration) { app.library.update(openClip, { duration: video.duration * 1000 }); app.changed(); }
});
$('#from').oninput = (e) => {
  e.target.value = Math.min(e.target.value, $('#to').value - 1);
  video.currentTime = e.target.value;
  paintTrim();
};
$('#to').oninput = (e) => {
  e.target.value = Math.max(e.target.value, Number($('#from').value) + 1);
  video.currentTime = e.target.value;
  paintTrim();
};
$('#cut').onclick = async () => {
  $('#cut').disabled = true;
  $('#cut').textContent = 'Cutting...';
  const result = await app.library.trim(openClip, $('#from').value * 1000, $('#to').value * 1000);
  $('#cut').textContent = 'Save cut';
  app.changed();
  if (result.success) openPlayer(result.clip.id);
  else { player.close(); app.fail(`Cut could not be saved: ${result.error}`); }
};
$('#title').onchange = (e) => { app.library.update(openClip, { title: e.target.value.trim(), named: false }); app.changed(); };
$('#favorite').onclick = () => { app.library.update(openClip, { favorite: !findClip().favorite }); renderFavorite(); app.changed(); };
$('#folder').onclick = () => overwolf.utils.openWindowsExplorer(findClip().url, () => {});
$('#copy').onclick = () => {
  overwolf.utils.placeOnClipboard(findClip().path ?? findClip().url);
  $('#copy').textContent = 'Copied';
  setTimeout(() => { $('#copy').textContent = 'Copy file path'; }, 1500);
};
$('#delete').onclick = async () => {
  if (!$('#delete').classList.contains('sure')) {
    $('#delete').classList.add('sure');
    $('#delete').textContent = 'Really delete?';
    return;
  }
  player.close(); // Releases the file, or Windows refuses to delete it.
  await playerClosed;
  await forgetFrame(openClip);
  const result = await app.library.remove(openClip);
  if (result.success) app.changed();
  else app.fail(`Clip could not be deleted: ${result.error}`);
};
$('#player-close').onclick = () => player.close();
player.addEventListener('close', () => {
  notePlayback();
  video.pause();
  letGo(video);
  document.body.classList.remove('watching');
  notifyClosed();
  app.library.watching = null;
  app.tidyNames(); // A new title also names the file.
});

/** Tells in the report whether the preview kept up. */
function notePlayback() {
  const { totalVideoFrames: total, droppedVideoFrames: dropped } = video.getVideoPlaybackQuality();
  if (total) app.recorder.noteGame(`preview: ${dropped} of ${total} frames dropped`);
}

$('#external').onclick = async () => {
  video.pause();
  const clip = findClip();
  const result = await app.audio.openVideo(await app.library.pathOf(clip));
  if (!result.success) app.fail(`The clip could not be opened in the Windows player: ${result.error}. Use "Open folder".`);
};

// Recorder -------------------------------------------------------------------------------

for (const [value, { name }] of Object.entries(RESOLUTIONS).sort(([, x], [, y]) => (x.height ?? 9999) - (y.height ?? 9999))) {
  $('[data-set="clips.resolution"]').append(el('option', { value, textContent: name }));
}

let drawnPc = null;

/** The lists of encoders and microphones, once Overwolf has told what this PC has. */
function renderPc(pc) {
  if (pc === drawnPc) return;
  drawnPc = pc;
  $('#encoder').replaceChildren(el('option', { value: 'auto', textContent: `Automatic (${pc.encoders[0].label})` }),
    ...pc.encoders.map((e) => el('option', { value: e.name, textContent: e.label })));
  $('#mic').replaceChildren(el('option', { value: '', textContent: 'Windows default' }), ...pc.mics.map((m) => el('option', { value: m.id, textContent: m.name })));
}

function renderRecorder() {
  const { recorder, settings: { clips } } = app;
  const starting = recorder.wantOn && !recorder.on && Date.now() >= recorder.retryAt;
  $('#rec-status').textContent = !clips.enabled ? 'Recorder off' : recorder.on ? 'Recorder on' : starting ? 'Starting recorder' : 'Recorder ready';
  const text = [];
  if (starting) text.push('Overwolf can take up to a minute. Stay in the game.');
  else if (!clips.inMenu) text.push('Runs in the Range and from agent select until the match ends.');
  if (recorder.wantOn && recorder.step > 0) text.push(`Overwolf refused your settings, so for now Gaboto uses ${STEPS[recorder.step].name}. It tries yours again later. This may cost more performance, and music may be recorded too.`);
  if (recorder.pc) {
    renderPc(recorder.pc);
    if (recorder.pc.encoders[0].software) text.push('Your graphics card has no built-in recorder, so the processor does the work. Use 720p at 30 FPS.');
    if (clips.gameOnly && !recorder.pc.filteredAudio) text.push("This version of Windows cannot record only Valorant's sound, so music is recorded too.");
  }
  $('#rec-detail').textContent = text.join(' ');
  $('#rec-hero').dataset.state = !clips.enabled ? 'off' : recorder.on ? 'recording' : 'ready';
  $('#rec-now').textContent = $('#rec-status').textContent;
  $('#rec-now').classList.toggle('recording', recorder.on);
  const size = app.gameSize;
  const mbps = bitrateMbps(clips, size);
  const resolution = clips.resolution !== 'game' ? RESOLUTIONS[clips.resolution].name : size ? `${size.width}×${size.height}` : 'Same as game';
  const figures = { Resolution: resolution, FPS: clips.fps, Mbps: mbps, 'MB per minute': decimal(mbps * 60 / 8, 0) };
  $('#figures').replaceChildren(...Object.entries(figures).map(([name, value]) => el('div', {}, el('dd', { textContent: value }), el('dt', { textContent: name }))));
  renderFps();
}

async function copyReport(button) {
  overwolf.utils.placeOnClipboard(await app.report());
  const label = button.textContent;
  button.textContent = 'Copied';
  setTimeout(() => { button.textContent = label; }, 1500);
}
$('#report').onclick = (e) => copyReport(e.target);
$('#error-report').onclick = (e) => copyReport(e.target);

function renderFolder() {
  overwolf.settings.getOverwolfVideosFolder((r) => { $('#video-folder').textContent = r.success ? r.path.Value : 'Overwolf video folder'; });
}
$('#change-folder').onclick = () => overwolf.utils.openFolderPicker($('#video-folder').textContent, (picked) => {
  if (!picked.success || !picked.path) return;
  overwolf.settings.setOverwolfVideosFolder(picked.path, (r) => {
    if (!r.success) app.fail(`The folder could not be changed: ${r.error}`);
    renderFolder();
  });
});

const FPS_STEPS = {
  ready: 'Go back to the Range now. The test starts in 10 seconds.',
  off: 'Measuring without the recorder...',
  on: 'Measuring with the recorder...',
};

function renderFps() {
  const test = app.fpsTest;
  const nodes = [];
  if (!test) nodes.push(el('p', { className: 'hint', textContent: 'Recording always uses a little graphics power. To measure it on your PC, enter the Range, start the test, then go back to the game for about a minute.' }));
  else if (test.step !== 'done') nodes.push(el('p', { textContent: FPS_STEPS[test.step] }));
  else if (!test.success) nodes.push(el('p', { textContent: test.error }));
  else {
    const top = Math.max(test.off, test.on);
    const row = (name, fps) => {
      const bar = el('i');
      bar.style.setProperty('--w', `${fps / top * 100}%`);
      return [el('span', { textContent: name }), bar, el('b', { textContent: `${decimal(fps, 0)} FPS` })];
    };
    const drop = (test.off - test.on) / test.off * 100;
    nodes.push(el('div', { className: 'result' }, ...row('Without recorder', test.off), ...row('With recorder', test.on)),
      el('p', { textContent: drop >= 1 ? `The recorder costs ${decimal(drop)}% FPS.` : 'No measurable FPS drop.' }));
  }
  if (!test || test.step === 'done') nodes.push(el('button', { className: 'button', textContent: test ? 'Test again' : 'Start FPS test', onclick: () => app.runFpsTest() }));
  $('#fps').replaceChildren(...nodes);
}

// Hotkeys --------------------------------------------------------------------------------

let listening = null;

function renderHotkeys() {
  overwolf.settings.hotkeys.get((result) => {
    if (!result.success) return;
    $('#hotkeys').replaceChildren(...result.globals.map((hotkey) => {
      const keys = hotkey.IsUnassigned ? ['Not set'] : hotkey.binding.split('+');
      const button = el('button', { className: 'key' }, ...keys.map((key) => el('kbd', { textContent: key.trim() })));
      button.setAttribute('aria-label', `${hotkey.title}: ${hotkey.IsUnassigned ? 'not set' : hotkey.binding}`);
      button.onclick = () => { listening = hotkey.name; button.classList.add('listening'); button.textContent = 'Press a key'; };
      return el('li', {}, el('span', { textContent: hotkey.title }), button);
    }));
  });
}

addEventListener('keydown', (e) => {
  if (!listening || ['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
  e.preventDefault();
  const name = listening;
  listening = null;
  e.stopImmediatePropagation();
  if (e.key === 'Escape') { renderHotkeys(); return; }
  overwolf.settings.hotkeys.assign({ name, modifiers: { ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey }, virtualKey: e.keyCode }, (result) => {
    if (!result.success) app.fail(`This key cannot be used: ${result.error}`);
    renderHotkeys();
  });
});

// Window ---------------------------------------------------------------------------------

for (const button of document.querySelectorAll('nav button')) {
  button.onclick = () => {
    document.querySelector('nav [aria-current]').removeAttribute('aria-current');
    button.setAttribute('aria-current', 'page');
    for (const view of document.querySelectorAll('[data-view]')) view.hidden = view.dataset.view !== button.dataset.page;
    $('main').scrollTop = 0;
    if (button.dataset.page === 'settings') renderHotkeys();
    if (button.dataset.page === 'music') refreshApps();
    if (button.dataset.page === 'recorder') renderFolder();
  };
}

function render() {
  $('#error').hidden = !app.lastError;
  $('#error p').textContent = app.lastError?.message ?? '';
  renderControls();
  renderMusic();
  renderTest();
  renderClips();
  renderRecorder();
}

$('#dismiss').onclick = () => app.dismissError();
overwolf.windows.getCurrentWindow(({ window: self }) => {
  // The same page is also the overlay inside Valorant.
  if (self.name === 'overlay') {
    document.body.classList.add('overlay');
    $('#minimize').hidden = true;
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && !listening && !player.open) overwolf.windows.close(self.id); });
  }
  $('#titlebar').onmousedown = $('#brand').onmousedown = (e) => { if (!e.target.closest('button')) overwolf.windows.dragMove(self.id); };
  $('#minimize').onclick = () => overwolf.windows.minimize(self.id);
  $('#close').onclick = () => overwolf.windows.close(self.id);
});

const unsubscribe = app.subscribe(render);
addEventListener('beforeunload', unsubscribe);
render();
refreshApps();
setInterval(refreshApps, 4000);
