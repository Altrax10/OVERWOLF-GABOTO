import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clipFromFile, Library, niceName, thumbnailOf } from '../app/js/library.js';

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
  library.add({ kind: 'clip', url: 'file:///x', path: `C:\\Videos\\Gaboto\\VALORANT\\s\\a b.mp4`, tags: ['Old clip'], kills: 0 });
  await library.restore();
  assert.equal(library.clips[0].thumbnail, 'overwolf://media/thumbnails/Gaboto/VALORANT/s/a+b.mp4');
});

test('a failed answer leaves the list alone', async () => {
  const { library } = setup({ success: false, error: 'no folder' });
  library.add({ kind: 'clip', url: OLD, tags: [], kills: 0 });
  assert.deepEqual(await library.restore(), { success: false, error: 'no folder', found: [], restored: 0 });
  assert.equal(library.clips.length, 1);
});

/** A disk that knows its files by path, as the plugin does. */
function withDisk(plays = () => true) {
  const disk = new Set(); const log = [];
  const data = {};
  const files = {
    rename: async (path, name) => {
      if (!disk.has(path)) return { success: false, error: 'in use' };
      const to = path.replace(/[^\\]+$/, `${name}.mp4`);
      disk.delete(path); disk.add(to);
      return { success: true, name: `${name}.mp4` };
    },
    remove: async (path) => ({ success: disk.delete(path) }),
    plays: async (url) => plays(url),
    log: (what) => log.push(what),
  };
  const overwolf = {
    settings: { getOverwolfVideosFolder: (cb) => cb({ success: true, path: { Value: 'D:\\Videos' } }) },
    io: { fileExists: (path, cb) => cb({ success: true, found: disk.has(path) }) },
    media: { videos: { getVideos: (cb) => cb({ success: true, videos: [...disk] }), deleteVideo: (_, cb) => cb({ success: false, error: 'unknown video' }) } },
  };
  return { disk, log, library: new Library(overwolf, { getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } }, files) };
}
const WHEN = new Date(2026, 11, 24, 19, 19, 28).getTime();
const onDisk = `D:\\Videos\\Gaboto\\${FOLDER.replace('/', '\\')}\\VALORANT 12-24-2026 19-19-28-289.mp4`;
const ACE = { kind: 'clip', url: OLD, thumbnail: 'pic', createdAt: WHEN, tags: ['Ace', 'Headshot'], map: 'Ascent', agent: 'KAY/O', kills: 5, favorite: true };

test('a file name tells date, map, agent and moment, or your own title', () => {
  assert.equal(niceName({ ...ACE, title: '' }), '2026-12-24_19-19-28_Ascent_KAY-O_Ace-Headshot');
  assert.equal(niceName({ ...ACE, map: null, agent: null, title: 'Clutch: 1 vs 3?' }), '2026-12-24_19-19-28_Clutch-1-vs-3');
});

test('renaming keeps the entry, its favorite and its picture, and the file is not listed twice', async () => {
  const { library, disk } = withDisk();
  disk.add(onDisk);
  library.add(ACE);
  await library.tidyNames();
  const name = '2026-12-24_19-19-28_Ascent_KAY-O_Ace-Headshot.mp4';
  assert.deepEqual([...disk], [onDisk.replace(/[^\\]+$/, name)]);
  const [clip] = library.clips;
  assert.equal(clip.url, OLD.replace(/[^/]+$/, name));
  assert.deepEqual([clip.favorite, clip.thumbnail, clip.path], [true, 'pic', [...disk][0]]);
  assert.equal((await library.restore()).restored, 0);
  assert.equal((await library.remove(clip.id)).success, true, 'also when Overwolf does not know the new name');
  assert.equal(disk.size, 0);
});

test('a name that Overwolf cannot open is taken back', async () => {
  const { library, disk } = withDisk(() => false);
  disk.add(onDisk);
  library.add(ACE);
  await library.tidyNames();
  assert.deepEqual([...disk], [onDisk]);
  assert.equal(library.clips[0].url, OLD);
  assert.equal(library.keepNames, true);
});

test('a clip that is open or in use keeps its name for now', async () => {
  const { library, disk } = withDisk();
  const { id } = library.add(ACE);
  await library.tidyNames();
  assert.equal(library.clips[0].url, OLD);
  disk.add(onDisk);
  library.watching = id;
  await library.tidyNames();
  assert.equal(library.clips[0].url, OLD);
  library.watching = null;
  await library.tidyNames();
  assert.ok(library.clips[0].named);
});

test('a renamed file still tells its story when the list is lost', () => {
  const clip = clipFromFile(OLD.replace(/[^/]+$/, '2026-12-24_19-19-28_Ascent_Jett_Ace.mp4'));
  assert.deepEqual([clip.createdAt, clip.title, clip.named], [WHEN, 'Ascent Jett Ace', true]);
});

test('clips saved by the Indonesian version stay, in English and with their favorite', () => {
  const saved = [
    { id: 'a', kind: 'clip', url: OLD, tags: ['Mati', '3K'], title: '', favorite: true },
    { id: 'b', kind: 'clip', url: NEW, tags: ['Klip lama'], title: 'Klip lama (potongan)', favorite: false, named: true },
    { id: 'c', kind: 'clip', url: 'x', tags: ['Menang'], title: 'Mati lampu', favorite: true },
  ];
  const { clips } = new Library({}, { getItem: () => JSON.stringify(saved), setItem() {} });
  assert.deepEqual(clips.map((c) => [c.id, c.tags.join(), c.title, c.favorite]),
    [['a', 'Death,3K', '', true], ['b', 'Old clip', 'Old clip (cut)', false], ['c', 'Victory', 'Mati lampu', true]]);
  assert.equal(clipFromFile('C:\\Gaboto\\2026-12-24_19-19-28_Klip-lama.mp4').title, 'Old clip');
});
