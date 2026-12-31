// A copy on one computer: no Cloudinary, no https, and the website at the same address as the API
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
// Taken before the helper replaces it, so this is the real one
const { uploadToCloudinary } = require('../utils/cloudinary');
const { start, stop, visitor, makeUser, makeSong } = require('./helpers/setup');

const FOLDER = path.join(__dirname, '..', 'uploads', 'audio');
const made = [];
const keep = (name) => {
  made.push(path.join(FOLDER, name));
  fs.writeFileSync(made.at(-1), 'test');
  return `/uploads/audio/${name}`;
};
const isThere = (url) => fs.existsSync(path.join(__dirname, '..', url));

let artist;
before(async () => { await start(); artist = await makeUser('artist'); });
after(async () => { for (const file of made) fs.rmSync(file, { force: true }); await stop(); });

test('without a Cloudinary account an upload keeps its place on the disk', async (t) => {
  const cloud = process.env.CLOUDINARY_CLOUD_NAME;
  process.env.CLOUDINARY_CLOUD_NAME = '';
  t.after(() => { process.env.CLOUDINARY_CLOUD_NAME = cloud; });
  const url = keep('test-kept.webp');
  assert.equal(await uploadToCloudinary('uploads/audio/test-kept.webp', 'streamflow/covers', 'image'), url);
  assert.ok(isThere(url));
});

test('deleting a song removes its files from the disk, but not one that another song shows', async () => {
  const [sound, cover] = [keep('test-sound.mp3'), keep('test-shared.webp')];
  const song = await makeSong(artist, { audioUrl: sound, coverImageUrl: cover });
  await makeSong(artist, { coverImageUrl: cover });
  assert.equal((await visitor(artist).delete(`/audios/${song._id}`)).status, 200);
  for (let i = 0; i < 50 && isThere(sound); i += 1) await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual([isThere(sound), isThere(cover)], [false, true]);
});

test('the address in BASE_URL may use the API, another one may not', async (t) => {
  const old = process.env.BASE_URL;
  process.env.BASE_URL = 'http://localhost:5295';
  t.after(() => { process.env.BASE_URL = old; });
  t.mock.method(console, 'error', () => {});
  const from = (origin) => visitor().get('/health').set('Origin', origin);
  assert.equal((await from('http://localhost:5295')).headers['access-control-allow-origin'], 'http://localhost:5295');
  assert.equal((await from('http://localhost:5999')).status, 500);
});

test('sign-in cookies need https in production, unless COOKIE_SECURE is false', async (t) => {
  t.after(() => { process.env.NODE_ENV = 'test'; delete process.env.COOKIE_SECURE; });
  const { setAccessToken } = require('../utils/cookie');
  const optionsNow = () => { let seen; setAccessToken({ cookie: (name, token, options) => { seen = options; } }, 'token'); return [seen.secure, seen.sameSite, seen.httpOnly]; };
  process.env.NODE_ENV = 'production';
  assert.deepEqual(optionsNow(), [true, 'none', true]);
  process.env.COOKIE_SECURE = 'false';
  assert.deepEqual(optionsNow(), [false, 'lax', true]);
});

test('an artist keeps their own picture when somebody else uploads a song they sing on', async () => {
  const [ana, ben] = [await makeUser('artist', { name: 'Ana Face', profileImg: '/ana.webp' }), await makeUser('artist', { name: 'Ben Face', profileImg: '/ben.webp' })];
  await makeSong(ana, { singer: 'Ana Face' });
  await makeSong(ben, { singer: 'Ben Face, Ana Face' });
  const { artists } = (await visitor().get('/audios?names=true')).body.names;
  assert.deepEqual(['Ana Face', 'Ben Face'].map((name) => artists.find((a) => a.name === name).image), ['/ana.webp', '/ben.webp']);
});
