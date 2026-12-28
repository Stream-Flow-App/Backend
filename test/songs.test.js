const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const { start, stop, visitor, makeUser, makeSong } = require('./helpers/setup');

const people = {};
const FILE = `/uploads/audio/test-${process.pid}.mp3`;
const ON_DISK = path.join(__dirname, '..', FILE);
const BYTES = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));

before(async () => {
  await start();
  for (const role of ['user', 'artist', 'moderator', 'admin']) people[role] = await makeUser(role);
  fs.mkdirSync(path.dirname(ON_DISK), { recursive: true });
  fs.writeFileSync(ON_DISK, BYTES);
});
after(async () => {
  fs.rmSync(ON_DISK, { force: true });
  await stop();
});

const stream = (who, song) => who.get(`/audios/stream/${song._id}`);

test('everyone can play an approved public song', async () => {
  const song = await makeSong(people.artist);
  assert.equal((await stream(visitor(), song)).status, 302);
  assert.equal((await stream(visitor(people.user), song)).status, 302);
});

for (const [name, fields] of [
  ['private', { isPrivate: true }],
  ['pending', { status: 'pending' }],
  ['rejected', { status: 'rejected' }],
]) {
  test(`a ${name} song plays only for its owner and staff`, async () => {
    const song = await makeSong(people.artist, fields);
    assert.equal((await stream(visitor(), song)).status, 404);
    assert.equal((await stream(visitor(people.user), song)).status, 404);
    assert.equal((await stream(visitor(await makeUser('artist')), song)).status, 404);
    assert.equal((await stream(visitor(people.artist), song)).status, 302);
    assert.equal((await stream(visitor(people.moderator), song)).status, 302);
    assert.equal((await stream(visitor(people.admin), song)).status, 302);
  });
}

test('a hidden song and a missing song answer the same', async () => {
  const hidden = await makeSong(people.artist, { isPrivate: true });
  const a = await stream(visitor(), hidden);
  const b = await stream(visitor(), { _id: '0123456789abcdef01234567' });
  assert.equal(a.status, b.status);
  assert.deepEqual(a.body, b.body);
});

test('a banned owner cannot play their own private song', async () => {
  const owner = await makeUser('artist', { bannedUntil: new Date(Date.now() + 3600_000) });
  const song = await makeSong(owner, { isPrivate: true });
  assert.equal((await stream(visitor(owner), song)).status, 404);
});

test('hidden songs stay out of the public list, search and artist page', async () => {
  const singer = `Hushed${process.pid}`;
  const shown = await makeSong(people.artist, { title: 'Shown', singer });
  let hiddenLength = 60000;
  for (const fields of [{ isPrivate: true }, { status: 'pending' }, { status: 'rejected' }]) {
    await makeSong(people.artist, { title: 'Hidden', singer, duration: (hiddenLength += 5000), ...fields });
  }
  const list = await visitor().get('/audios?limit=100');
  const search = await visitor().get(`/audios/search?q=${singer}`);
  const page = await visitor().get(`/api/users/public/${people.artist.username}`);
  assert.ok(!list.body.audios.some((s) => s.title === 'Hidden'));
  assert.deepEqual(search.body.audios.map((s) => s._id), [shown.id]);
  assert.ok(page.body.audios.some((s) => s.title === 'Shown'));
  assert.ok(!page.body.audios.some((s) => s.title === 'Hidden'));
});

test('a public playlist leaves out songs the visitor may not hear', async () => {
  const Playlist = require('../models/playlist.Model');
  const open = await makeSong(people.artist);
  const hidden = await makeSong(people.artist, { isPrivate: true });
  const playlist = await Playlist.create(people.artist._id, { name: 'Mixed', isPublic: true }, [open._id, hidden._id]);
  const songs = async (who) => (await who.get(`/api/playlists/${playlist._id}`)).body.playlist.audio.map((s) => s._id);
  assert.deepEqual(await songs(visitor()), [open.id]);
  assert.deepEqual(await songs(visitor(people.artist)), [open.id, hidden.id]);
});

test('a private playlist opens only for its owner', async () => {
  const Playlist = require('../models/playlist.Model');
  const playlist = await Playlist.create(people.user._id, { name: 'Mine' });
  assert.equal((await visitor().get(`/api/playlists/${playlist._id}`)).status, 403);
  assert.equal((await visitor(people.artist).get(`/api/playlists/${playlist._id}`)).status, 403);
  assert.equal((await visitor(people.user).get(`/api/playlists/${playlist._id}`)).status, 200);
});

test('nobody can add a song they may not hear to a playlist', async () => {
  const Playlist = require('../models/playlist.Model');
  const hidden = await makeSong(people.artist, { isPrivate: true });
  const playlist = await Playlist.create(people.user._id, { name: 'Mine' });
  const res = await visitor(people.user).post(`/api/playlists/${playlist._id}/songs`).send({ songId: hidden.id });
  assert.equal(res.status, 404);
});

test('a song file cannot be downloaded directly from the uploads folder', async () => {
  assert.equal((await visitor().get(FILE)).status, 404);
});

test('the player gets only the part of the song it asks for', async () => {
  const song = await makeSong(people.artist, { audioUrl: FILE });
  const res = await stream(visitor(), song).set('Range', 'bytes=100-199').buffer(true);
  assert.equal(res.status, 206);
  assert.equal(res.headers['content-range'], 'bytes 100-199/1000');
  assert.deepEqual(res.body, BYTES.subarray(100, 200));
});

test('a part with no end runs to the end, and a part past the end is refused', async () => {
  const song = await makeSong(people.artist, { audioUrl: FILE });
  const rest = await stream(visitor(), song).set('Range', 'bytes=900-').buffer(true);
  assert.equal(rest.status, 206);
  assert.equal(rest.headers['content-range'], 'bytes 900-999/1000');
  assert.equal(rest.body.length, 100);
  assert.equal((await stream(visitor(), song).set('Range', 'bytes=5000-')).status, 416);
});

test('an upload waits for review, unless staff uploaded it', async () => {
  const cover = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer();
  const upload = (who) => who.post('/audios/upload')
    .field({ title: 'Upload', genre: 'Test', singer: 'Someone', duration: '60', status: 'approved' })
    .attach('audio', BYTES, { filename: 'song.mp3', contentType: 'audio/mpeg' })
    .attach('cover', cover, { filename: 'cover.png', contentType: 'image/png' });
  assert.equal((await upload(visitor())).status, 401);
  const byArtist = await upload(visitor(people.artist));
  assert.equal(byArtist.status, 201);
  assert.equal(byArtist.body.audio.status, 'pending');
  const byStaff = await upload(visitor(people.moderator));
  assert.equal(byStaff.body.audio.status, 'approved');
});

test('an artist who edits an approved song sends it back to review', async () => {
  const song = await makeSong(people.artist);
  const res = await visitor(people.artist).put(`/audios/${song._id}`).send({ title: 'New title' });
  assert.equal(res.body.audio.status, 'pending');
  assert.equal((await stream(visitor(), song)).status, 404);
});

test('a part that ends past the end is shortened, and the last bytes can be asked for', async () => {
  const song = await makeSong(people.artist, { audioUrl: FILE });
  for (const [range, expected] of [['bytes=900-5000', '900-999'], ['bytes=-100', '900-999'], ['bytes=-5000', '0-999'], ['bytes=0-0', '0-0']]) {
    const res = await stream(visitor(), song).set('Range', range).buffer(true);
    assert.equal(res.status, 206, range);
    assert.equal(res.headers['content-range'], `bytes ${expected}/1000`, range);
  }
});

test('a range that makes no sense gets the whole song', async () => {
  const song = await makeSong(people.artist, { audioUrl: FILE });
  for (const range of ['bytes=abc', 'bytes=-', 'bytes=200-100', 'bytes=0-1,5-9']) {
    const res = await stream(visitor(), song).set('Range', range).buffer(true);
    assert.equal(res.status, 200, range);
    assert.equal(res.body.length, 1000, range);
  }
  assert.equal((await stream(visitor(), song).set('Range', 'bytes=-0')).status, 416);
});

test('listening time goes up, never down', async () => {
  const song = await makeSong(people.artist, { totalListenSeconds: 100 });
  const listen = (listenedSeconds) => visitor().post(`/audios/${song._id}/listen`).send({ listenedSeconds, isNewPlay: false });
  assert.equal((await listen(-100)).body.totalListenSeconds, 100);
  assert.equal((await listen(30)).body.totalListenSeconds, 130);
});
