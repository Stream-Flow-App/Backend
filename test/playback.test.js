const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, visitor, makeUser, makeSong } = require('./helpers/setup');

let songs;
before(async () => {
  await start();
  const artist = await makeUser('artist');
  songs = await Promise.all([1, 2, 3, 4].map(() => makeSong(artist)));
});
after(stop);

const URL = '/api/users/profile/playback';
const state = (song, currentTime, extra) => ({ songId: songs[song].id, currentTime, queue: songs.map((s) => s.id), ...extra });
const save = (device, body) => device.put(URL).send(body);

test('an old tab cannot overwrite what another device saved later', async () => {
  const fan = await makeUser();
  const [laptop, phone] = [visitor(fan), visitor(fan)];
  assert.equal((await save(laptop, state(0, 30, { version: 0, tab: 'laptop' }))).body.version, 1);
  assert.equal((await save(phone, state(2, 95, { version: 1, tab: 'phone' }))).body.version, 2);

  const late = await save(laptop, state(0, 31, { version: 1, tab: 'laptop' }));
  assert.equal(late.status, 409);
  assert.equal(late.body.version, 2);
  assert.equal(late.body.savedBy, 'phone');
  assert.equal(late.body.lastPlayback.songId._id, songs[2].id);
  assert.equal((await phone.get(URL)).body.lastPlayback.currentTime, 95);
});

test('a first save also cannot replace a state it does not know', async () => {
  const fan = await makeUser();
  await save(visitor(fan), state(1, 10, { version: 0, tab: 'a' }));
  assert.equal((await save(visitor(fan), state(0, 5, { version: 0, tab: 'b' }))).status, 409);
});

test('a tab can save again when it missed the answer to its own save', async () => {
  const fan = await makeUser();
  const laptop = visitor(fan);
  await save(laptop, state(0, 1, { version: 0, tab: 'laptop' }));
  const again = await save(laptop, state(0, 2, { version: 0, tab: 'laptop' }));
  assert.equal(again.status, 200);
  assert.equal(again.body.version, 2);
});

test('of two devices that save at the same moment, one is told', async () => {
  const fan = await makeUser();
  const answers = await Promise.all(['a', 'b', 'c'].map((tab, i) => save(visitor(fan), state(i, i, { version: 0, tab }))));
  assert.deepEqual(answers.map((r) => r.status).sort(), [200, 409, 409]);
});

test('the earlier website, which sends no version, can still save', async () => {
  const fan = await makeUser();
  const old = visitor(fan);
  assert.equal((await save(old, state(0, 1))).status, 200);
  assert.equal((await save(old, state(1, 2))).status, 200);
  assert.equal((await old.get('/api/users/profile/data')).body.user.lastPlayback.songId._id, songs[1].id);
});

test('shuffle comes back together with the order from before it', async () => {
  const fan = await makeUser();
  const ids = songs.map((s) => s.id);
  await save(visitor(fan), state(3, 0, { queue: [...ids].reverse(), isShuffled: true, originalQueue: ids, version: 0, tab: 'a' }));
  const { lastPlayback } = (await visitor(fan).get('/api/users/profile/data')).body.user;
  assert.equal(lastPlayback.isShuffled, true);
  assert.equal(lastPlayback.version, 1);
  assert.deepEqual(lastPlayback.queue.map((s) => s._id), [...ids].reverse());
  assert.deepEqual(lastPlayback.originalQueue, ids);
});

test('a visitor who is not signed in gets nothing', async () => {
  assert.equal((await visitor().get(URL)).status, 401);
});
