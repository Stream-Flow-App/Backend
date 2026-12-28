const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, visitor, makeUser, makeSong } = require('./helpers/setup');

let artist; let fan; let admin; let Album; let songs;
before(async () => {
  await start();
  Album = require('../models/album.Model');
  [artist, fan, admin] = [await makeUser('artist'), await makeUser(), await makeUser('admin')];
  songs = await Promise.all([0, 1, 2, 3].map((n) => makeSong(artist, { title: `S${n}`, coverImageUrl: `https://files.test/${n}.jpg` })));
});
after(stop);

const ids = (...places) => places.map((n) => songs[n].id);
const makeAlbum = (extra) => Album.create(artist.id, { name: 'Album', isPublic: true, status: 'approved', cover: 'https://files.test/own.jpg', ...extra }, ids(0, 1));
const saveAlbum = (who, album) => visitor(who).post('/api/playlists').send({ name: 'Whatever', audio: ids(3), originalId: album._id });
const make = async (who, body) => (await visitor(who).post('/api/playlists').send({ name: 'Mix', ...body })).body.playlist;
const open = async (who, id) => (await visitor(who).get(`/api/playlists/${id}`)).body.playlist;
const listOf = (list) => list.audio.map((s) => s._id);
const approve = (album) => visitor(admin).patch(`/api/admin/album/${album._id}/approve`);

test('the profile tells the website who it is, so an owner can be recognised', async () => {
  const { user } = (await visitor(fan).get('/api/users/profile/data')).body;
  const playlist = await make(fan);
  assert.equal(user.id, fan.id);
  assert.equal((await open(fan, playlist._id)).owner._id, user.id);
});

test('a saved album is copied from the album, with its cover', async () => {
  const album = await makeAlbum();
  const res = await saveAlbum(fan, album);
  assert.equal(res.status, 201);
  assert.equal(res.body.playlist.originalId, album._id);
  assert.equal(res.body.playlist.isSavedAlbum, true);
  assert.equal(res.body.playlist.name, 'Album');
  assert.equal(res.body.playlist.cover, 'https://files.test/own.jpg');
  assert.deepEqual(res.body.playlist.audio, ids(0, 1));
});

test("an artist's edit reaches saved copies only when it is approved", async () => {
  const album = await makeAlbum();
  const { _id } = (await saveAlbum(fan, album)).body.playlist;
  const edit = (body) => visitor(artist).put(`/api/albums/${album._id}`).send(body);

  await edit({ name: 'Rude', audio: ids(3) });
  await visitor(admin).patch(`/api/admin/album/${album._id}/reject`);
  assert.equal((await open(fan, _id)).name, 'Album');
  assert.deepEqual(listOf(await open(fan, _id)), ids(0, 1));

  await edit({ name: 'New', audio: ids(2, 0) });
  assert.equal((await open(fan, _id)).name, 'Album');
  assert.equal((await approve(album)).status, 200);
  assert.equal((await open(fan, _id)).name, 'New');
  assert.deepEqual(listOf(await open(fan, _id)), ids(2, 0));
});

test('an edit by the staff reaches saved copies right away', async () => {
  const album = await makeAlbum();
  const { _id } = (await saveAlbum(fan, album)).body.playlist;
  await visitor(admin).put(`/api/albums/${album._id}`).send({ name: 'Fixed' });
  assert.equal((await open(fan, _id)).name, 'Fixed');
});

test('one song added to or removed from an album is reviewed, and then reaches saved copies', async () => {
  const album = await makeAlbum();
  const { _id } = (await saveAlbum(fan, album)).body.playlist;
  await visitor(artist).post(`/api/albums/${album._id}/songs`).send({ songId: songs[2].id });
  assert.equal((await Album.byId(album._id)).status, 'pending');
  assert.deepEqual(listOf(await open(fan, _id)), ids(0, 1));
  await approve(album);
  assert.deepEqual(listOf(await open(fan, _id)), ids(0, 1, 2));

  await visitor(artist).delete(`/api/albums/${album._id}/songs/${songs[0].id}`);
  assert.equal((await Album.byId(album._id)).status, 'pending');
  await approve(album);
  assert.deepEqual(listOf(await open(fan, _id)), ids(1, 2));
});

test('a song that is already in the album does not send it to review', async () => {
  const album = await makeAlbum();
  assert.equal((await visitor(artist).post(`/api/albums/${album._id}/songs`).send({ songId: songs[0].id })).status, 400);
  assert.equal((await Album.byId(album._id)).status, 'approved');
});

test('a saved album cannot be changed, only removed', async () => {
  const album = await makeAlbum();
  const { _id } = (await saveAlbum(fan, album)).body.playlist;
  const url = `/api/playlists/${_id}`;
  assert.equal((await visitor(fan).post(`${url}/songs`).send({ songId: songs[3].id })).status, 400);
  assert.equal((await visitor(fan).delete(`${url}/songs/${songs[0].id}`)).status, 400);
  assert.equal((await visitor(fan).put(url).send({ name: 'Mine' })).status, 400);
  assert.deepEqual(listOf(await open(fan, _id)), ids(0, 1));
  assert.equal((await visitor(fan).delete(url)).status, 200);
});

test('when the artist deletes the album, the copy stays and becomes an ordinary playlist', async () => {
  const album = await makeAlbum();
  const { _id } = (await saveAlbum(fan, album)).body.playlist;
  await visitor(artist).delete(`/api/albums/${album._id}`);
  assert.deepEqual(listOf(await open(fan, _id)), ids(0, 1));
  assert.equal((await visitor(fan).put(`/api/playlists/${_id}`).send({ name: 'Mine' })).body.playlist.name, 'Mine');
});

test('an album that is not public or not approved cannot be saved by others', async () => {
  for (const extra of [{ isPublic: false }, { status: 'pending' }]) {
    assert.equal((await saveAlbum(fan, await makeAlbum(extra))).status, 403);
    assert.equal((await saveAlbum(artist, await makeAlbum(extra))).status, 201);
  }
});

test('saving the same album or playlist from two devices at once gives one copy', async () => {
  const album = await makeAlbum();
  const albums = await Promise.all([1, 2, 3].map(() => saveAlbum(fan, album)));
  assert.deepEqual(albums.map((r) => r.status).sort(), [200, 200, 201]);
  assert.equal(new Set(albums.map((r) => r.body.playlist._id)).size, 1);

  const shared = await make(artist, { isPublic: true, audio: ids(0, 1) });
  const clones = await Promise.all([1, 2, 3].map(() => visitor(fan).post(`/api/playlists/clone/${shared._id}`)));
  assert.equal(new Set(clones.map((r) => r.body.playlist._id)).size, 1);
  assert.notEqual((await visitor(admin).post(`/api/playlists/clone/${shared._id}`)).body.playlist._id, clones[0].body.playlist._id);
});

test('a playlist keeps its own cover when a song is removed', async () => {
  const { _id } = await make(fan, { audio: ids(0, 1), coverUrl: 'https://files.test/mine.jpg' });
  await visitor(fan).delete(`/api/playlists/${_id}/songs/${songs[0].id}`);
  assert.equal((await open(fan, _id)).cover, 'https://files.test/mine.jpg');
});

test('a playlist without a cover shows the one of its first song', async () => {
  const { _id, cover } = await make(fan, { audio: ids(1, 2) });
  assert.equal(cover, 'https://files.test/1.jpg');
  const remove = (n) => visitor(fan).delete(`/api/playlists/${_id}/songs/${songs[n].id}`);
  await remove(1);
  assert.equal((await open(fan, _id)).cover, 'https://files.test/2.jpg');
  await remove(2);
  assert.equal((await open(fan, _id)).cover, 'No Cover');
});

test('a description can be emptied, and stays when it is not sent', async () => {
  const { _id } = await make(fan, { description: 'Hello' });
  const edit = (body) => visitor(fan).put(`/api/playlists/${_id}`).send(body);
  await edit({ name: 'Other' });
  assert.equal((await open(fan, _id)).description, 'Hello');
  await edit({ description: '' });
  assert.equal((await open(fan, _id)).description, 'No Description');
});
