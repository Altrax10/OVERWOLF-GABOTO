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
function withDisk(lengthOf = () => 10) {
  const disk = new Set(); const log = []; const joined = [];
  const data = {};
  const files = {
    rename: async (path, name) => {
      if (!disk.has(path)) return { success: false, error: 'in use' };
      const to = path.replace(/[^\\]+$/, `${name}.mp4`);
      disk.delete(path); disk.add(to);
      return { success: true, name: `${name}.mp4` };
    },
    remove: async (path) => ({ success: disk.delete(path) }),
    lengthOf: async (url) => lengthOf(url),
    wait: async () => {},
    log: (what) => log.push(what),
  };
  const overwolf = {
    settings: { getOverwolfVideosFolder: (cb) => cb({ success: true, path: { Value: 'D:\\Videos' } }) },
    io: { fileExists: (path, cb) => cb({ success: true, found: disk.has(path) }) },
    media: { videos: { getVideos: (cb) => cb({ success: true, videos: [...disk] }), deleteVideo: (_, cb) => cb({ success: false, error: 'unknown video' }),
      createVideoCompositionFiles: (urls, name, cb) => { joined.push(urls); cb({ success: true, url: `file:///${name}`, path: `D:\\${name}` }); } } },
  };
  return { disk, log, joined, library: new Library(overwolf, { getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } }, files) };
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
  const { library, disk } = withDisk(() => 0);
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

const part = (n, patch) => ({ kind: 'clip', url: `part${n}.mp4`, path: `D:\\part${n}.mp4`, thumbnail: `pic${n}`, createdAt: WHEN + n * 1000, streak: 's', map: 'Ascent', agent: 'Jett', ...patch });

test('the clip with the whole ace replaces the 4K before it', async () => {
  const { library, joined } = withDisk();
  library.add(part(1, { fit: 'whole', kills: 4, tags: ['4K'], favorite: true }));
  library.add(part(2, { fit: 'whole', kills: 5, tags: ['Ace'] }));
  library.add(part(3, { streak: 'other', fit: 'whole', kills: 2, tags: ['2K'] }));
  await library.mergeStreaks();
  assert.deepEqual(library.clips.map((c) => [c.url, c.favorite]), [['part3.mp4', false], ['part2.mp4', true]]);
  assert.deepEqual(joined, []);
});

test('parts of an ace that took longer than the buffer are joined in order', async () => {
  const { library, joined } = withDisk((url) => (url.startsWith('file') ? 20 : 10));
  library.add(part(1, { fit: 'whole', kills: 4, tags: ['4K', 'Manual'] }));
  library.add(part(2, { fit: 'next', kills: 5, tags: ['Ace'] }));
  await library.mergeStreaks();
  assert.deepEqual(joined, [['part1.mp4', 'part2.mp4']]);
  assert.equal(library.clips.length, 1);
  const [clip] = library.clips;
  assert.deepEqual([clip.tags, clip.kills, clip.duration, clip.thumbnail], [['Ace', 'Manual'], 5, 20000, 'pic1']);
});

test('parts stay when the joined video is not complete, and say that they belong together', async () => {
  const { library } = withDisk((url) => (url.startsWith('file') ? 3 : 10));
  library.add(part(1, { fit: 'whole', kills: 4, tags: ['4K'] }));
  library.add(part(2, { fit: 'next', kills: 5, tags: ['Ace'] }));
  await library.mergeStreaks();
  assert.deepEqual(library.clips.map((c) => c.title), ['Ace, part 2', 'Ace, part 1']);
});

test('nothing is merged while one of the clips is being watched', async () => {
  const { library } = withDisk();
  library.watching = library.add(part(1, { fit: 'whole', kills: 4, tags: ['4K'] })).id;
  library.add(part(2, { fit: 'whole', kills: 5, tags: ['Ace'] }));
  await library.mergeStreaks();
  assert.equal(library.clips.length, 2);
});

test('clips that were split before can be joined by hand', async () => {
  const { library } = withDisk((url) => (url.startsWith('file') ? 20 : 10));
  const a = library.add(part(1, { streak: undefined, kills: 4, tags: ['4K'] }));
  const b = library.add(part(2, { streak: undefined, kills: 5, tags: ['Ace'] }));
  assert.equal((await library.join([b.id])).success, false);
  assert.equal((await library.join([b.id, a.id])).success, true);
  assert.deepEqual(library.clips.map((c) => c.tags), [['Ace']]);
});
