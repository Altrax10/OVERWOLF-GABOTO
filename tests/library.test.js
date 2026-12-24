import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Library, thumbnailOf } from '../app/js/library.js';

const FOLDER = 'VALORANT/VALORANT_12-24-2026_19-18-53-113';
const OLD = `overwolf://media/replays/Gaboto/${FOLDER}/VALORANT+12-24-2026+19-19-28-289.mp4`;
const NEW = `overwolf://media/replays/Gaboto/${FOLDER}/VALORANT+12-24-2026+19-20-42-333.mp4`;

function setup(answer) {
  const data = {};
  const storage = { getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } };
  const overwolf = { media: { videos: { getVideos: (cb) => cb(answer) } } };
  return { library: new Library(overwolf, storage), reopen: () => new Library(overwolf, storage) };
}

test('videos missing from the list come back, newest first, and only once', async () => {
  const { library, reopen } = setup({ success: true, videos: [OLD, NEW] });
  assert.equal((await library.restore()).restored, 2);
  assert.deepEqual(library.clips.map((c) => c.url), [NEW, OLD]);
  assert.equal(library.clips[1].createdAt, new Date(2026, 11, 24, 19, 19, 28).getTime());
  assert.equal(library.clips[1].thumbnail, OLD.replace('replays', 'thumbnails'));
  assert.equal((await library.restore()).restored, 0);
  assert.equal(reopen().clips.length, 2);
});

test('a listed clip is recognised when Overwolf gives its path instead of its url', async () => {
  const path = 'C:\\Videos\\Gaboto\\VALORANT 12-24-2026 19-19-28-289.mp4';
  const { library } = setup({ success: true, videos: [path] });
  library.add({ kind: 'clip', url: OLD, tags: ['Ace'], kills: 5 });
  assert.equal((await library.restore()).restored, 0);
  library.clips = [];
  await library.restore();
  assert.equal(library.clips[0].url, 'file:///C:/Videos/Gaboto/VALORANT%2012-24-2026%2019-19-28-289.mp4');
  assert.equal(library.clips[0].path, path);
});

test('the picture is found however Overwolf writes the video', () => {
  const picture = OLD.replace('replays', 'thumbnails');
  assert.equal(thumbnailOf(OLD), picture);
  assert.equal(thumbnailOf(OLD.replaceAll('+', '%20')), picture);
  const file = `${FOLDER}/VALORANT 12-24-2026 19-19-28-289.mp4`;
  assert.equal(thumbnailOf(`C:\\Videos\\Gaboto\\${file.replaceAll('/', '\\')}`), picture);
  assert.equal(thumbnailOf(encodeURI(`file:///C:/Videos/Gaboto/${file}`)), picture);
  assert.equal(thumbnailOf('cut.mp4'), undefined);
});

test('clips put back earlier without a picture get one', async () => {
  const { library } = setup({ success: true, videos: [] });
  library.add({ kind: 'clip', url: 'file:///x', path: `C:\\Videos\\Gaboto\\VALORANT\\s\\a b.mp4`, tags: ['Klip lama'], kills: 0 });
  await library.restore();
  assert.equal(library.clips[0].thumbnail, 'overwolf://media/thumbnails/Gaboto/VALORANT/s/a+b.mp4');
});

test('a failed answer leaves the list alone', async () => {
  const { library } = setup({ success: false, error: 'no folder' });
  library.add({ kind: 'clip', url: OLD, tags: [], kills: 0 });
  assert.deepEqual(await library.restore(), { success: false, error: 'no folder', found: [], restored: 0 });
  assert.equal(library.clips.length, 1);
});
