const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, visitor, makeUser, makeSong } = require('./helpers/setup');

let artist;
let db;
before(async () => {
  await start();
  ({ db } = require('../config/postgres'));
  artist = await makeUser('artist');
});
after(stop);

const list = async (query) => (await visitor().get('/audios').query({ limit: 100, ...query })).body.audios.map((s) => s.title).sort();
const search = async (q) => (await visitor().get('/audios/search').query({ q })).body.audios.map((s) => s.title).sort();
const names = async (table, like) => (await db.query(`SELECT name FROM ${table} WHERE name ILIKE $1 ORDER BY name`, [`%${like}%`])).rows.map((r) => r.name);

test('an artist is one row, however the name is written', async () => {
  for (const singer of ['Nova Reyes', 'nova reyes', ' NOVA   REYES ', 'Nova-Reyes', 'Nóva Reyes']) await makeSong(artist, { singer });
  assert.deepEqual(await names('artists', 'nova'), ['Nova Reyes']);
  assert.equal((await list({ artist: 'NOVA REYES' })).length, 5);
});

test('a song with two artists is found under each of them', async () => {
  await makeSong(artist, { title: 'Duet', singer: 'Ida Crane, Sol Vega' });
  await makeSong(artist, { title: 'Turned', singer: 'sol vega,ida crane' });
  await makeSong(artist, { title: 'Guest', singer: 'Ida Crane feat. Lio' });
  assert.deepEqual(await list({ artist: 'Ida Crane' }), ['Duet', 'Guest', 'Turned']);
  assert.deepEqual(await list({ artist: 'Sol Vega' }), ['Duet', 'Turned']);
  assert.deepEqual(await list({ artist: 'Lio' }), ['Guest']);
});

test('the order of genres does not make another genre', async () => {
  for (const [title, genre] of [['One', 'Trance, Dub'], ['Two', 'dub / TRANCE'], ['Three', 'Dub']]) await makeSong(artist, { title, genre });
  assert.deepEqual(await names('genres', 'dub'), ['Dub']);
  assert.deepEqual(await list({ genre: 'dub' }), ['One', 'Three', 'Two']);
  assert.deepEqual(await list({ genre: 'Trance' }), ['One', 'Two']);
});

test('a song tells its artists and genres as lists and as text, in the order they were given', async () => {
  const { _id } = await makeSong(artist, { singer: 'Zed Moor, Abel Finch, zed moor', genre: 'slow jazz, Blues' });
  const mine = (await visitor(artist).get('/audios/mine?limit=100')).body.audios.find((s) => s._id === _id);
  assert.deepEqual([mine.artists, mine.singer], [['Zed Moor', 'Abel Finch'], 'Zed Moor, Abel Finch']);
  assert.deepEqual([mine.genres, mine.genre], [['Slow Jazz', 'Blues'], 'Slow Jazz, Blues']);
});

test('a comma inside a known name does not split it', async () => {
  await makeSong(artist, { title: 'Solo', singer: ['Tyler, The Baker'] });
  const { artists } = await makeSong(artist, { title: 'Pair', singer: 'Mira Lund, tyler, the baker' });
  assert.deepEqual(artists, ['Mira Lund', 'Tyler, The Baker']);
});

test('an edit replaces the names, and search follows it and every rename', async () => {
  const song = await makeSong(artist, { title: 'Paperweight', singer: 'Healsy Quint', genre: 'Glitch' });
  await require('../models/song.Model').update(song._id, { singer: 'Halsy Quint' });
  assert.deepEqual(await search('healsy'), []);
  assert.deepEqual(await search('halsy'), ['Paperweight']);
  await db.query("UPDATE artists SET name = 'Wren Aldous' WHERE name = 'Halsy Quint'");
  await db.query("UPDATE genres SET name = 'Clicks' WHERE name = 'Glitch'");
  assert.deepEqual([await search('quint'), await search('wren'), await search('click')], [[], ['Paperweight'], ['Paperweight']]);
  await require('../models/song.Model').update(song._id, { title: 'Stone' });
  assert.deepEqual([await search('paperw'), await search('aldous')], [[], ['Stone']]);
});

test('a name with signs is found with and without them', async () => {
  await makeSong(artist, { title: 'Signed', singer: 'QUAR/Z', genre: 'Z-Funk' });
  for (const q of ['quarz', 'quar/z', 'zfunk', 'z-funk']) assert.ok((await search(q)).includes('Signed'), q);
});

test('a name nobody uses takes the next spelling', async () => {
  const song = await makeSong(artist, { singer: 'KESTRAL BAY' });
  await require('../models/song.Model').remove(song._id);
  assert.equal((await makeSong(artist, { singer: 'Kestral Bay' })).singer, 'Kestral Bay');
  assert.equal((await makeSong(artist, { singer: 'kestral bay' })).singer, 'Kestral Bay');
});

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const upload = (who, fields) => visitor(who).post('/audios/upload')
  .field({ title: 'Twice Told', genre: 'Folk', singer: 'Una Vale, Bo', duration: '186000', ...fields })
  .attach('audio', Buffer.from('ID3'), { filename: 'a.mp3', contentType: 'audio/mpeg' })
  .attach('cover', PIXEL, { filename: 'c.png', contentType: 'image/png' });

test('the same person cannot upload the same song twice, even at the same moment', async () => {
  const both = await Promise.all([upload(artist), upload(artist, { title: 'twice  told', singer: 'bo, una vale' })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  assert.equal((await upload(artist)).status, 409);
  // Another version, another artist and another uploader are not repeats
  assert.equal((await upload(artist, { duration: '240000' })).status, 201);
  assert.equal((await upload(artist, { singer: 'Una Vale' })).status, 201);
  assert.equal((await upload(await makeUser('artist'))).status, 201);
});

test('a refused song may be uploaded again', async () => {
  await makeSong(artist, { title: 'Second Try', singer: 'Una Vale, Bo', duration: 186000, status: 'rejected' });
  assert.equal((await upload(artist, { title: 'Second Try' })).status, 201);
});

test('signs alone are not a name', async () => {
  for (const fields of [{ singer: ' , ,' }, { genre: '- / -' }]) assert.equal((await upload(artist, { title: 'Nameless', ...fields })).status, 400);
});

test('the update turns the old texts into links and leaves nothing out', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { Client } = require('pg');
  const folder = path.join(__dirname, '../db/migrations');
  await db.query('CREATE DATABASE before_names');
  const url = new URL(process.env.DATABASE_URL);
  url.pathname = '/before_names';
  const old = new Client(url.href);
  await old.connect();
  try {
    const files = fs.readdirSync(folder).sort();
    const at = files.indexOf('006_artists_and_genres.sql');
    for (const file of files.slice(0, at)) await old.query(fs.readFileSync(path.join(folder, file), 'utf8'));
    await old.query("INSERT INTO users (id, name, username, email, password) VALUES ('u', 'Old', 'old', 'old@x.test', 'x')");
    const songs = [
      ['a', 'Duo', 'Ada Lund, Bix', 'Electronic, EDM', 200], ['b', 'Solo', 'ada  lund', 'EDM', 186000], ['c', 'Again', 'Ada Lund', 'edm,Electronic', 150000],
      ['d', 'Low', 'Bix', 'indie folk', 90], ['e', 'Golden', 'Huntrix', 'Kpop', 194000], ['f', 'Sounds', 'HUNTRX', 'Kpop', 250000],
    ];
    await old.query("INSERT INTO genres SELECT DISTINCT ON (genre_key(g)) g FROM unnest($1::text[]) g", [songs.map((s) => s[3])]);
    for (const [id, title, singer, genre, duration] of songs) {
      await old.query(`INSERT INTO songs (id, title, singer, genre, duration, audio_url, cover_image_url, uploaded_by)
        VALUES ($1, $2, $3, (SELECT name FROM genres WHERE genre_key(name) = genre_key($4)), $5, 'a', 'c', 'u')`, [id, title, singer, genre, duration]);
    }
    for (const file of files.slice(at)) await old.query(fs.readFileSync(path.join(folder, file), 'utf8'));

    const all = async (sql) => (await old.query(sql)).rows.map((r) => Object.values(r).join(' '));
    assert.deepEqual(await all('SELECT name FROM artists ORDER BY name COLLATE "C"'), ['Ada Lund', 'Bix', 'HUNTR/X']);
    assert.deepEqual(await all('SELECT name FROM genres ORDER BY name COLLATE "C"'), ['EDM', 'Electronic', 'Indie Folk', 'K-Pop']);
    assert.deepEqual(await all("SELECT song_id, string_agg(name, '+' ORDER BY position) FROM song_genres GROUP BY 1 ORDER BY 1"), ['a Electronic+EDM', 'b EDM', 'c EDM+Electronic', 'd Indie Folk', 'e K-Pop', 'f K-Pop']);
    assert.deepEqual(await all('SELECT duration FROM songs ORDER BY id'), ['200000', '186000', '150000', '90000', '194000', '250000']);
    assert.deepEqual(await all("SELECT id FROM songs WHERE search @@ song_query(ARRAY['lun'], false) ORDER BY id"), ['a', 'b', 'c']);
  } finally {
    await old.end();
  }
});

test('the first page can bring every genre and artist, not only those of its own songs', async () => {
  const hall = { category: 'podcast' };
  const make = async (fields) => db.query("UPDATE songs SET category = 'podcast' WHERE id = $1", [(await makeSong(artist, fields))._id]);
  await make({ title: 'Hall 1', singer: 'Mira Holt, Teo Lark', genre: 'Swing' });
  await make({ title: 'Hall 2', singer: 'Mira Holt', genre: 'Swing, Tango' });
  await make({ title: 'Hall 3', singer: 'Orla Finn', genre: 'Tango' });
  await make({ title: 'Hall 4', singer: 'Hidden Name', genre: 'Hidden Genre', isPrivate: true });
  await make({ title: 'Hall 5', singer: 'Waiting Name', genre: 'Waiting Genre', status: 'pending' });
  const read = async (query) => (await visitor().get('/audios').query({ limit: 1, ...hall, ...query })).body;
  const of = ({ names: found }) => [found.genres.map((g) => g.name).sort(), found.artists.map((a) => a.name).sort()];

  const first = await read({ names: true });
  assert.equal(first.audios.length, 1);
  assert.deepEqual(of(first), [['Swing', 'Tango'], ['Mira Holt', 'Orla Finn', 'Teo Lark']]);
  // Another name can still be chosen, but never one that finds nothing
  assert.deepEqual(of(await read({ names: true, artist: 'teo lark' })), [['Swing'], ['Mira Holt', 'Orla Finn', 'Teo Lark']]);
  assert.deepEqual(of(await read({ names: true, genre: 'Tango' })), [['Swing', 'Tango'], ['Mira Holt', 'Orla Finn']]);
  assert.equal((await read({})).names, undefined);
});

test('a favourite tells its names as lists and as text too', async () => {
  const song = await makeSong(artist, { singer: 'Ada Quill, Bo Reed', genre: 'Swing' });
  const fan = visitor(await makeUser('user'));
  await fan.post(`/api/users/favorites/${song._id}`);
  const [liked] = (await fan.get('/api/users/favorites')).body.favorites;
  assert.deepEqual([liked.artists, liked.singer, liked.genre], [['Ada Quill', 'Bo Reed'], 'Ada Quill, Bo Reed', 'Swing']);
});
