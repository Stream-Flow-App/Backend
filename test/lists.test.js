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
const see = async (who, album) => (await visitor(who).get(`/api/albums/${album._id}`)).body.album;
const edit = (who, album, body) => visitor(who).put(`/api/albums/${album._id}`).send(body);
const waiting = async () => (await visitor(admin).get('/api/admin/albums/pending')).body.albums;
const reject = (album) => visitor(admin).patch(`/api/admin/album/${album._id}/reject`);
const approve = (album) => visitor(admin).patch(`/api/admin/album/${album._id}/approve`);

test('the profile tells the website who it is, so an owner can be recognised', async () => {
  const { user } = (await visitor(fan).get('/api/users/profile/data')).body;
  const playlist = await make(fan);
  assert.equal(user.id, fan.id);
  assert.equal((await open(fan, playlist._id)).owner._id, user.id);
});

test('a saved album shows the album, with its cover, and copies nothing', async () => {
  const album = await makeAlbum();
  const res = await saveAlbum(fan, album);
  assert.equal(res.status, 201);
  assert.equal(res.body.playlist.originalId, album._id);
  assert.equal(res.body.playlist.isSavedAlbum, true);
  assert.equal(res.body.playlist.name, 'Album');
  assert.equal(res.body.playlist.cover, 'https://files.test/own.jpg');
  assert.deepEqual(res.body.playlist.audio, ids(0, 1));
  const { db } = require('../config/postgres');
  assert.equal((await db.query('SELECT 1 FROM playlists WHERE owner_id = $1 AND name = $2', [fan.id, 'Album'])).rowCount, 0);
});

test("an artist's edit reaches listeners only when it is approved", async () => {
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

test('an edit by the staff reaches listeners right away', async () => {
  const album = await makeAlbum();
  const { _id } = (await saveAlbum(fan, album)).body.playlist;
  await visitor(admin).put(`/api/albums/${album._id}`).send({ name: 'Fixed' });
  assert.equal((await open(fan, _id)).name, 'Fixed');
});

test('one song added to or removed from an album is reviewed, and then reaches listeners', async () => {
  const album = await makeAlbum();
  const { _id } = (await saveAlbum(fan, album)).body.playlist;
  await visitor(artist).post(`/api/albums/${album._id}/songs`).send({ songId: songs[2].id });
  assert.equal((await see(artist, album)).status, 'pending');
  assert.deepEqual(listOf(await open(fan, _id)), ids(0, 1));
  await approve(album);
  assert.deepEqual(listOf(await open(fan, _id)), ids(0, 1, 2));

  await visitor(artist).delete(`/api/albums/${album._id}/songs/${songs[0].id}`);
  assert.equal((await see(artist, album)).status, 'pending');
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

// ---- edits of a public album ----

test('a public album stays public, as it was, while an edit waits for review', async () => {
  const album = await makeAlbum();
  const { body } = await edit(artist, album, { name: 'Next', audio: ids(3) });
  assert.deepEqual([body.album._id, body.album.name, body.album.status, body.album.isLive], [album._id, 'Next', 'pending', true]);

  for (const who of [undefined, fan]) assert.deepEqual([(await see(who, album)).name, listOf(await see(who, album))], ['Album', ids(0, 1)]);
  const lists = await Promise.all([visitor().get('/api/albums/public'), visitor().get(`/api/users/public/${artist.username}`)]);
  for (const { body: { albums } } of lists) assert.deepEqual(albums.filter((a) => ['Next', 'Album'].includes(a.name) && a._id === album._id).map((a) => a.name), ['Album']);

  const mine = (await visitor(artist).get('/api/albums/me')).body.albums;
  assert.deepEqual(mine.filter((a) => a.name === 'Next' || a._id === album._id).map((a) => [a._id, a.name, a.status]), [[album._id, 'Next', 'pending']]);
  assert.deepEqual((await waiting()).filter((a) => a._id === album._id).map((a) => [a.name, a.isEdit, listOf(a)]), [['Next', true, ids(3)]]);

  await edit(artist, album, { description: 'And a second change' }); // still one edit
  assert.equal((await waiting()).filter((a) => a._id === album._id).length, 1);
  await approve(album);
  const now = await see(fan, album);
  assert.deepEqual([now.name, now.description, now.status, listOf(now)], ['Next', 'And a second change', 'approved', ids(3)]);
  assert.equal((await waiting()).filter((a) => a._id === album._id).length, 0);
  assert.equal((await see(artist, album)).isLive, undefined);
});

test('a rejected edit leaves the album public, and the artist can correct it', async () => {
  const album = await makeAlbum();
  await edit(artist, album, { name: 'Rude' });
  await reject(album);
  assert.equal((await see(fan, album)).name, 'Album');
  assert.deepEqual([(await see(artist, album)).name, (await see(artist, album)).status], ['Rude', 'rejected']);
  await edit(artist, album, { name: 'Polite' });
  await approve(album);
  assert.equal((await see(fan, album)).name, 'Polite');
});

test('a moderator who corrects a waiting edit changes the edit, not the public album', async () => {
  const album = await makeAlbum();
  await edit(artist, album, { name: 'Typpo' });
  await edit(admin, album, { name: 'Typo' });
  assert.equal((await see(fan, album)).name, 'Album');
  await approve(album);
  assert.equal((await see(fan, album)).name, 'Typo');
});

test('making an album private does not wait for review, and takes the open edit along', async () => {
  const album = await makeAlbum();
  const { _id } = (await saveAlbum(fan, album)).body.playlist;
  await edit(artist, album, { name: 'Secret name' });
  assert.equal((await edit(artist, album, { isPublic: false })).status, 200);
  assert.equal((await visitor(fan).get(`/api/albums/${album._id}`)).status, 403);
  assert.equal((await see(artist, album)).name, 'Secret name');

  // The link stays in the library, but tells nothing about the album
  const saved = await open(fan, _id);
  assert.deepEqual([saved.name, saved.isAvailable, saved.cover, saved.audio], ['Unavailable album', false, 'No Cover', []]);
  const listed = (await visitor(fan).get('/api/playlists/me?limit=100')).body.playlists.find((p) => p._id === _id);
  assert.deepEqual([listed.name, listed.isAvailable, listed.audio], ['Unavailable album', false, []]);

  await edit(artist, album, { isPublic: true });
  assert.equal((await open(fan, _id)).isAvailable, false);
  await approve(album);
  assert.deepEqual([(await open(fan, _id)).name, listOf(await open(fan, _id))], ['Secret name', ids(0, 1)]);
});

test('when the staff hide an album, a waiting edit does not bring it back', async () => {
  const album = await makeAlbum();
  await edit(artist, album, { name: 'Next' });
  await edit(admin, album, { isPublic: false });
  await approve(album);
  assert.equal((await visitor(fan).get(`/api/albums/${album._id}`)).status, 403);
});

test('the staff can take down a public album', async () => {
  const album = await makeAlbum();
  const { _id } = (await saveAlbum(fan, album)).body.playlist;
  await reject(album);
  assert.equal((await visitor(fan).get(`/api/albums/${album._id}`)).status, 403);
  assert.equal((await open(fan, _id)).isAvailable, false);
  assert.equal((await visitor(fan).delete(`/api/playlists/${_id}`)).status, 200);
});

test('deleting an album with a waiting edit leaves listeners the version they had', async () => {
  const album = await makeAlbum();
  const { _id } = (await saveAlbum(fan, album)).body.playlist;
  await edit(artist, album, { name: 'Never reviewed', audio: ids(3) });
  await visitor(artist).delete(`/api/albums/${album._id}`);
  const kept = await open(fan, _id);
  assert.deepEqual([kept.name, kept.cover, kept.isSavedAlbum, kept.originalId, listOf(kept)], ['Album', 'https://files.test/own.jpg', false, null, ids(0, 1)]);
  assert.equal((await waiting()).some((a) => a.name === 'Never reviewed'), false);
});

test('two edits at the same moment are one edit with both changes', async () => {
  const album = await makeAlbum();
  await Promise.all([edit(artist, album, { name: 'Both' }), edit(artist, album, { description: 'Kept' }),
    visitor(artist).post(`/api/albums/${album._id}/songs`).send({ songId: songs[2].id })]);
  await approve(album);
  const now = await see(fan, album);
  assert.deepEqual([now.name, now.description, listOf(now)], ['Both', 'Kept', ids(0, 1, 2)]);
});

test('the library lists playlists and saved albums together, page by page, with the songs this person may hear', async () => {
  const reader = await makeUser();
  const [open_, hidden] = [songs[0], await makeSong(artist, { isPrivate: true })];
  const names = [];
  for (let n = 0; n < 3; n += 1) {
    await make(reader, { name: `List ${n}`, audio: ids(1, 0) });
    await saveAlbum(reader, await Album.create(artist.id, { name: `Saved ${n}`, isPublic: true, status: 'approved' }, [hidden.id, open_.id]));
    names.unshift(`List ${n}`); names.unshift(`Saved ${n}`);
  }
  const pages = await Promise.all([1, 2].map((page) => visitor(reader).get(`/api/playlists/me?limit=4&page=${page}`)));
  const all = pages.flatMap((r) => r.body.playlists);
  assert.deepEqual(all.map((p) => p.name), names);
  assert.deepEqual([pages[0].body.totalCount, pages[0].body.totalPages], [6, 2]);
  for (const p of all) assert.deepEqual(p.audio, p.isSavedAlbum ? ids(0) : ids(1, 0));
  assert.equal(all[0].cover, hidden.coverImageUrl);
});
