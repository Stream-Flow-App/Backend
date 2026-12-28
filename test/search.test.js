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
