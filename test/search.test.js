const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, visitor, makeUser, makeSong } = require('./helpers/setup');

let artist;
before(async () => {
  await start();
  artist = await makeUser('artist');
});
after(stop);

const find = async (q) => (await visitor().get('/audios/search').query({ q })).body.audios.map((s) => s.title);
const add = (title, singer, fields) => makeSong(artist, { title, singer, genre: 'Ambient', ...fields });

test('a song is found at every letter while its name is typed', async () => {
  await add('Running Olives', 'Beautiful Zoé');
  for (const word of ['running', 'olives', 'beautiful', 'zoé']) {
    for (let n = 1; n <= word.length; n += 1) assert.deepEqual(await find(word.slice(0, n)), ['Running Olives'], word.slice(0, n));
  }
});

test('another form of a word still finds the song', async () => {
  await add('Lantern', 'Quill');
  assert.deepEqual(await find('lanterns'), ['Lantern']);
  await add('Runway', 'Quill');
  assert.ok(!(await find('running')).includes('Runway'), 'a cut word is not the start of another');
  assert.deepEqual(await find('antern'), [], 'the middle of a word is not a match');
});

test('songs with all the words come before newer songs with one of them', async () => {
  await add('Velvet Harbour', 'Moss');
  await add('Velvet Canyon', 'Moss');
  await add('Harsh Winter', 'Moss');
  const found = await find('velvet har');
  assert.equal(found[0], 'Velvet Harbour');
  assert.equal(found.length, 3);
});

test('every page of a search continues where the last one ended', async () => {
  for (let i = 0; i < 7; i += 1) await add(i % 2 ? `Cobalt Plume ${i}` : `Cobalt ${i}`, 'Drift');
  for (const limit of [1, 2, 3, 5]) {
    const titles = [];
    for (let page = 1; page <= Math.ceil(7 / limit) + 1; page += 1) {
      const { body } = await visitor().get('/audios/search').query({ q: 'plu cobalt', limit, page });
      assert.equal(body.totalAudios, 7);
      titles.push(...body.audios.map((s) => s.title));
    }
    assert.deepEqual(titles, ['Cobalt Plume 5', 'Cobalt Plume 3', 'Cobalt Plume 1', 'Cobalt 6', 'Cobalt 4', 'Cobalt 2', 'Cobalt 0'], `pages of ${limit}`);
  }
});

test('small words count only when there is nothing else', async () => {
  await add('Over The Fjord', 'Kestrel');
  await add('The Glacier', 'Kestrel');
  assert.deepEqual(await find('the fjo'), ['Over The Fjord']);
  assert.deepEqual((await find('the')).sort(), ['Over The Fjord', 'The Glacier']);
});

test('names with signs, digits and Arabic letters are found in parts', async () => {
  await add('QX/VB', 'Feat.Jorvik');
  await add('24K Dream', 'Pim');
  await add('ليالي القمر', 'فيروز');
  for (const q of ['vb', 'qx/vb', 'jorv']) assert.deepEqual(await find(q), ['QX/VB'], q);
  assert.deepEqual(await find('24'), ['24K Dream']);
  for (const q of ['ليا', 'فيرو']) assert.deepEqual(await find(q), ['ليالي القمر'], q);
});

test('signs alone find nothing and break nothing', async () => {
  for (const q of ["'", ':*', '& |', '!!', '\\', '%', '(', '<->', "a' | b:*"]) {
    const answer = await visitor().get('/audios/search').query({ q });
    assert.equal(answer.status, 200, q);
    if (!/[a-z]/.test(q)) assert.deepEqual(answer.body.audios, [], q);
  }
});

test('part of a name does not reveal a hidden song', async () => {
  await add('Wyvern One', 'Tarn', { isPrivate: true });
  await add('Wyvern Two', 'Tarn', { status: 'pending' });
  assert.deepEqual(await find('wyv'), []);
});

test('playlists and albums are counted over all pages, also past the last one', async () => {
  const { db } = require('../config/postgres');
  const owner = await makeUser('artist');
  for (const table of ['playlists', 'albums']) {
    await db.query(`INSERT INTO ${table} (name, owner_id, is_public, status) SELECT 'Quokka ' || n, $1, true, 'approved' FROM generate_series(1, 5) n`, [owner._id]);
    await db.query(`INSERT INTO ${table} (name, owner_id, is_public, status) VALUES ('Quokka hidden', $1, false, 'approved')`, [owner._id]);
  }
  const page = async (n) => (await visitor().get('/audios/search').query({ q: 'quokka', limit: 2, page: n })).body;
  for (const [n, shown] of [[1, 2], [3, 1], [4, 0]]) {
    const body = await page(n);
    assert.deepEqual([body.playlists.length, body.totalPlaylists, body.albums.length, body.totalAlbums], [shown, 5, shown, 5], `page ${n}`);
    assert.equal(body.playlists[0]?.total, undefined);
  }
});

test('the order of the words changes neither the songs nor their number', async () => {
  const owner = await makeUser('artist');
  for (const title of ['Umber Falcon', 'Falcon', 'Umber', 'Falcon Umber Two']) await makeSong(owner, { title });
  const read = async (q) => { const { audios, totalAudios } = (await visitor().get('/audios/search').query({ q })).body; return [totalAudios, ...audios.map((s) => s.title)]; };
  const found = await read('umber falcon');
  assert.equal(found[0], 4);
  assert.deepEqual(found.slice(1, 3).sort(), ['Falcon Umber Two', 'Umber Falcon']);
  assert.deepEqual(await read('falcon umber'), found);
});

test('the number of songs is right as soon as a song or its owner changes', async () => {
  const [owner, admin] = [await makeUser('artist'), await makeUser('admin')];
  const songs = [];
  for (const title of ['Wombat one', 'Wombat two', 'Wombat three']) songs.push(await makeSong(owner, { title }));
  // Each question is new to the 30 seconds that whole answers are kept, so only the kept number can be old
  let limit = 10;
  const total = async () => (await visitor().get('/audios/search').query({ q: 'wombat', limit: limit++ })).body.totalAudios;
  assert.equal(await total(), 3);
  assert.equal((await visitor(admin).delete(`/api/admin/audios/${songs[0]._id}`)).status, 200);
  assert.equal(await total(), 2);
  assert.equal((await visitor(admin).put(`/audios/${songs[1]._id}`).field({ title: 'Renamed' })).status, 200);
  assert.equal(await total(), 1);
  const ban = (durationHours) => visitor(admin).put(`/api/admin/users/${owner.username}/ban`).send({ durationHours });
  assert.equal((await ban('forever')).status, 200);
  assert.equal(await total(), 0);
  assert.equal((await ban(0)).status, 200);
  assert.equal(await total(), 1);
});
