const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { start, stop, visitor, makeUser, makeSong } = require('./helpers/setup');

let db;
let tx;
before(async () => {
  await start();
  ({ db, tx } = require('../config/postgres'));
});
after(stop);

const songsOf = async (table, key, id) => (await db.query(`SELECT song_id, position FROM ${table} WHERE ${key} = $1 ORDER BY position`, [id])).rows.map((r) => r.song_id);

test('deleting a song takes it out of every album, playlist and favourites list', async () => {
  const [artist, fan] = [await makeUser('artist'), await makeUser()];
  const [gone, kept] = [await makeSong(artist), await makeSong(artist)];
  const album = await require('../models/album.Model').create(artist._id, { name: 'Album' }, [gone._id, kept._id]);
  const playlist = await require('../models/playlist.Model').create(fan._id, { name: 'Mix' }, [gone._id, kept._id]);
  await visitor(fan).post(`/api/users/favorites/${gone._id}`);
  await visitor(fan).post(`/api/users/favorites/${kept._id}`);

  assert.equal((await visitor(artist).delete(`/audios/${gone._id}`)).status, 200);
  assert.deepEqual(await songsOf('album_songs', 'album_id', album._id), [kept.id]);
  assert.deepEqual(await songsOf('playlist_songs', 'playlist_id', playlist._id), [kept.id]);
  const { favorites } = (await visitor(fan).get('/api/users/favorites')).body;
  assert.deepEqual(favorites.map((s) => s._id), [kept.id]);
});

test('songs added at the same moment all arrive, once each', async () => {
  const fan = await makeUser();
  const songs = await Promise.all(Array.from({ length: 8 }, () => makeSong(fan)));
  const playlist = await require('../models/playlist.Model').create(fan._id, { name: 'Busy' });
  const add = (song) => visitor(fan).post(`/api/playlists/${playlist._id}/songs`).send({ songId: song.id });
  const answers = await Promise.all([...songs, songs[0], songs[1]].map(add));

  assert.equal(answers.filter((r) => r.status === 200).length, 8);
  assert.equal(answers.filter((r) => r.status === 400).length, 2);
  const { rows } = await db.query('SELECT position FROM playlist_songs WHERE playlist_id = $1 ORDER BY position', [playlist._id]);
  assert.deepEqual(rows.map((r) => r.position), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('two people asking for the same username get one account and one polite refusal', async () => {
  const register = (n) => visitor().post('/api/users/register').send({ username: 'wanted', email: `wanted${n}@example.com`, password: 'Correct!Pass1' });
  const statuses = (await Promise.all([register(1), register(2)])).map((r) => r.status).sort();
  assert.deepEqual(statuses, [201, 400]);
});

test('reviewing an application is saved completely or not at all', async () => {
  const [person, admin] = [await makeUser(), await makeUser('admin')];
  const Application = require('../models/artistApplication.Model');
  const { _id } = await Application.submit(person._id, { bio: 'I sing about transactions.' });
  // The message to the person breaks a rule, so the approval and the new role must not stay either
  await assert.rejects(Application.review(_id, admin, { status: 'approved', notes: '', notification: { title: 'Hi', message: 'Hi', type: 'not-a-type' } }), { code: '23514' });
  assert.equal((await Application.byUser(person._id)).status, 'pending');
  assert.equal((await require('../models/user.Model').byId(person._id)).role, 'user');
});

test('search finds a name with or without its accents, and any of the words', async () => {
  const song = await makeSong(await makeUser('artist'), { singer: 'Zoé Quantique', title: 'Running Lights' });
  for (const q of ['zoe', 'Zoé', 'run', 'nothing lights']) {
    const { audios } = (await visitor().get(`/audios/search?q=${encodeURIComponent(q)}`)).body;
    assert.deepEqual(audios.map((s) => s._id), [song.id], q);
  }
});

test('nobody but this server can read the tables', async () => {
  const { rows } = await db.query("SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND NOT relrowsecurity");
  assert.deepEqual(rows, []);
  await makeSong(await makeUser('artist'));
  // The same rights that the web API of Supabase gives to a visitor
  await db.query('CREATE ROLE anon; GRANT USAGE ON SCHEMA public TO anon; GRANT ALL ON ALL TABLES IN SCHEMA public TO anon;');
  await tx(async (client) => {
    await client.query('SET LOCAL ROLE anon');
    for (const table of ['users', 'sessions', 'songs', 'saved_albums', 'genres', 'artists', 'song_artists', 'song_genres', 'notifications']) {
      assert.equal((await client.query(`SELECT 1 FROM ${table}`)).rowCount, 0, table);
    }
  });
});

test('running the database updates again changes nothing', async () => {
  const count = async () => (await db.query('SELECT count(*)::int AS n FROM schema_migrations')).rows[0].n;
  const earlier = await count();
  await Promise.all([require('../db/migrate')(), require('../db/migrate')()]);
  assert.equal(await count(), earlier);
});

test('the player resumes, without a song that was hidden later', async () => {
  const [artist, fan] = [await makeUser('artist'), await makeUser()];
  const [now, next] = [await makeSong(artist), await makeSong(artist)];
  await visitor(fan).put('/api/users/profile/playback').send({ songId: now.id, currentTime: 42, queue: [now.id, next.id] });
  await require('../models/song.Model').update(next._id, { isPrivate: true });
  const { lastPlayback } = (await visitor(fan).get('/api/users/profile/data')).body.user;
  assert.equal(lastPlayback.currentTime, 42);
  assert.equal(lastPlayback.songId._id, now.id);
  assert.deepEqual(lastPlayback.queue.map((s) => s._id), [now.id]);
});

test('a genre is one row, however people write it', async () => {
  const artist = await makeUser('artist');
  const Song = require('../models/song.Model');
  const made = [];
  for (const genre of ['Trip-Hop', 'trip hop', ' TRIP  HOP ', 'Triphop']) made.push(await makeSong(artist, { genre }));
  assert.deepEqual(made.map((s) => s.genre), Array(4).fill('Trip-Hop'));
  assert.equal((await Song.update((await makeSong(artist))._id, { genre: 'trip-hop', singer: '  Two   Words ' })).singer, 'Two Words');
  for (const asked of ['trip-hop', 'Trip Hop']) {
    const { audios } = (await visitor().get('/audios').query({ genre: asked })).body;
    assert.equal(audios.length, 5, asked);
  }
  assert.equal((await visitor().get('/audios').query({ genre: 'nothing' })).body.audios.length, 0);

  await db.query("UPDATE genres SET name = 'Trip Hop' WHERE name = 'Trip-Hop'"); // renamed once, right everywhere
  assert.equal((await Song.byId(made[2]._id)).genre, 'Trip Hop');
  await assert.rejects(db.query("UPDATE song_genres SET name = 'Unknown to us' WHERE song_id = $1", [made[0]._id]), { code: '23503' });
  await assert.rejects(db.query("INSERT INTO genres (name) VALUES ('triphop')"), { code: '23505' });
});

test('a phone number can be set and emptied, and is empty at first', async () => {
  const user = await makeUser();
  const save = async (phone) => (await visitor(user).put('/api/users/profile').field('phone', phone)).body.user.phone;
  assert.equal((await visitor(user).get('/api/users/profile/data')).body.user.phone, null);
  assert.equal(await save('+20 100'), '+20 100');
  assert.equal((await visitor(user).put('/api/users/profile').field('name', 'Same phone')).body.user.phone, '+20 100');
  assert.equal(await save(''), null);
  assert.equal(await save('+20 100'), '+20 100');
  assert.equal(await save('No Phone Number'), null); // a page from before this change
});

test('the copy from MongoDB keeps ids, order and links, and leaves out what points to nothing', async () => {
  const { ObjectId } = mongoose.Types;
  const mongo = mongoose.connection.db;
  const [owner, orphanOwner, a, b, lost, album, copy, missing] = Array.from({ length: 8 }, () => new ObjectId());
  const song = (_id, uploadedBy, extra) => ({ _id, uploadedBy, title: 'T', singer: 'S', genre: 'G', duration: 10, audioUrl: 'https://f/a', coverImageUrl: 'https://f/c', status: 'approved', ...extra });
  await mongo.collection('users').insertOne({ _id: owner, name: 'Old Owner', username: 'oldowner', email: 'Old@Example.com', password: 'hash', role: 'artist', tokenVersion: 3, favorites: [b, a, missing], lastPlayback: { songId: a, currentTime: 7, queue: [a, b] } });
  await mongo.collection('audios').insertMany([song(a, owner, { totalListenSeconds: -5 }), song(b, owner, { genre: ' g ', singer: 'S ' }), song(lost, orphanOwner)]);
  await mongo.collection('albums').insertOne({ _id: album, name: 'Old Album', owner, audio: [b, a, b, missing], isPublic: true, status: 'approved' });
  await mongo.collection('playlists').insertOne({ _id: copy, name: 'Old Copy', owner, audio: [b, a], originalId: album });

  const copyFromMongo = require('../db/copy-from-mongo');
  assert.equal(await copyFromMongo(), null); // PostgreSQL has people in it, so nothing happens
  await db.query('TRUNCATE users CASCADE');
  const report = await copyFromMongo();

  assert.deepEqual(report.songs, { found: 3, copied: 2 });
  assert.deepEqual((await db.query('SELECT DISTINCT g.name AS genre, a.name AS singer, duration FROM songs JOIN song_genres g ON g.song_id = id JOIN song_artists a ON a.song_id = id')).rows, [{ genre: 'G', singer: 'S', duration: 10000 }]);
  assert.equal((await db.query('SELECT phone FROM users')).rows[0].phone, null);
  assert.deepEqual(await songsOf('album_songs', 'album_id', String(album)), [String(b), String(a)]);
  const { rows: [saved] } = await db.query('SELECT album_id FROM saved_albums WHERE id = $1', [String(copy)]);
  assert.equal(saved.album_id, String(album));
  const user = await require('../models/user.Model').byEmail('old@example.com', { secrets: true });
  assert.equal(user._id, String(owner));
  assert.equal(user.tokenVersion, 3);
  const session = visitor(user);
  assert.deepEqual((await session.get('/api/users/favorites')).body.favorites.map((s) => s._id), [String(b), String(a)]);
  assert.equal((await session.get('/api/users/profile/data')).body.user.lastPlayback.currentTime, 7);
  assert.equal(await mongo.collection('users').countDocuments(), 1); // the old data is still there
});
