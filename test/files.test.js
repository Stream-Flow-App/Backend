const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { start, stop, visitor, makeUser, makeSong, uploads, removedFiles, filesRemoved } = require('./helpers/setup');

const CLOUD = 'https://res.cloudinary.com/test-cloud';
const audio = (name) => `${CLOUD}/video/upload/v17/streamflow/audio/${name}.mp3`;
const cover = (name) => `${CLOUD}/image/upload/v17/streamflow/covers/${name}.webp`;
const withFiles = (owner, name) => makeSong(owner, { audioUrl: audio(name), coverImageUrl: cover(name) });

let artist;
let admin;
let db;
before(async () => {
  await start();
  ({ db } = require('../config/postgres'));
  [artist, admin] = [await makeUser('artist'), await makeUser('admin')];
});
after(stop);
beforeEach(() => {
  removedFiles.length = 0;
  removedFiles.trouble = false;
  Object.assign(uploads, { url: cover('new'), trouble: false });
});

test('deleting a song removes its sound and cover', async () => {
  const song = await withFiles(artist, 'own');
  assert.equal((await visitor(artist).delete(`/audios/${song._id}`)).status, 200);
  assert.deepEqual(await filesRemoved(), ['image streamflow/covers/own', 'video streamflow/audio/own']);
});

test('a song deleted by staff loses its files too', async () => {
  const song = await withFiles(artist, 'staff');
  assert.equal((await visitor(admin).delete(`/api/admin/audios/${song._id}`)).status, 200);
  assert.deepEqual(await filesRemoved(), ['image streamflow/covers/staff', 'video streamflow/audio/staff']);
});

test('a file something else still shows is kept', async () => {
  const names = ['album', 'playlist', 'profile', 'song'];
  const songs = [];
  for (const name of names) songs.push(await withFiles(artist, name));
  await db.query("INSERT INTO albums (name, owner_id, cover) VALUES ('Keeps', $1, $2)", [artist._id, cover('album')]);
  // The same picture in another size has another address
  await db.query("INSERT INTO playlists (name, owner_id, cover) VALUES ('Keeps', $1, $2)", [artist._id, cover('playlist').replace('/upload/', '/upload/f_auto,w_480/')]);
  await db.query('UPDATE users SET profile_img = $2 WHERE id = $1', [admin._id, cover('profile')]);
  await makeSong(artist, { audioUrl: audio('song'), coverImageUrl: cover('song') });
  for (const song of songs) await visitor(artist).delete(`/audios/${song._id}`);
  assert.deepEqual(await filesRemoved(), ['video streamflow/audio/album', 'video streamflow/audio/playlist', 'video streamflow/audio/profile']);
});

test('only files of songs in our own cloud are removed', async () => {
  const odd = [
    ['https://res.cloudinary.com/another-cloud/video/upload/v1/streamflow/audio/x.mp3', `${CLOUD}/image/upload/v1/streamflow/genres/pop.jpg`],
    ['/uploads/audio/local.mp3', 'https://files.test/image/upload/v1/streamflow/covers/x.webp'],
    [`${CLOUD}/video/upload/v1/streamflow/audio/../covers/x.mp3`, `${CLOUD}/image/upload/v1/samples/x.webp`],
  ];
  for (const [audioUrl, coverImageUrl] of odd) await visitor(artist).delete(`/audios/${(await makeSong(artist, { audioUrl, coverImageUrl }))._id}`);
  assert.deepEqual(await filesRemoved(), []);
});

test('nothing is removed when the delete is refused', async () => {
  const song = await withFiles(artist, 'refused');
  assert.equal((await visitor(await makeUser('artist')).delete(`/audios/${song._id}`)).status, 403);
  assert.deepEqual(await filesRemoved(), []);
});

test('the song is deleted also when Cloudinary fails', async () => {
  const song = await withFiles(artist, 'down');
  removedFiles.trouble = true;
  assert.equal((await visitor(artist).delete(`/audios/${song._id}`)).status, 200);
  await filesRemoved();
  assert.equal((await visitor(artist).get('/audios/mine?limit=100')).body.audios.some((s) => s._id === song._id), false);
});

/** Edits a song, with a new cover unless told otherwise. */
const edit = async (song, fields = {}, { who = artist, newCover = true } = {}) => {
  const call = visitor(who).put(`/audios/${song._id}`).field({ title: 'Edited', ...fields });
  if (!newCover) return call;
  const picture = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer();
  return call.attach('cover', picture, { filename: 'cover.png', contentType: 'image/png' });
};
const coverNow = async (song) => (await db.query('SELECT cover_image_url AS url FROM songs WHERE id = $1', [song._id])).rows[0].url;

test('a new cover removes the old one, and leaves the sound', async () => {
  const mine = await withFiles(artist, 'first');
  assert.equal((await edit(mine)).status, 200);
  assert.equal(await coverNow(mine), cover('new'));
  const other = await withFiles(artist, 'second');
  assert.equal((await edit(other, {}, { who: admin })).status, 200);
  assert.deepEqual(await filesRemoved(), ['image streamflow/covers/first', 'image streamflow/covers/second']);
});

test('an old cover that an album still shows is kept', async () => {
  const song = await withFiles(artist, 'shown');
  await db.query("INSERT INTO albums (name, owner_id, cover) VALUES ('Shows', $1, $2)", [artist._id, cover('shown')]);
  assert.equal((await edit(song)).status, 200);
  assert.deepEqual(await filesRemoved(), []);
});

test('the cover stays when an edit brings none, or when it cannot be uploaded', async () => {
  const song = await withFiles(artist, 'stays');
  assert.equal((await edit(song, {}, { newCover: false })).status, 200);
  uploads.trouble = true;
  await edit(song);
  assert.equal(await coverNow(song), cover('stays'));
  assert.deepEqual(await filesRemoved(), []);
});

test('a refused edit keeps the old cover and removes the new one', async () => {
  const song = await withFiles(artist, 'refusal');
  uploads.url = cover('unwanted');
  assert.equal((await edit(song, { singer: ',' })).status, 400);
  assert.equal(await coverNow(song), cover('refusal'));
  assert.deepEqual(await filesRemoved(), ['image streamflow/covers/unwanted']);
});
