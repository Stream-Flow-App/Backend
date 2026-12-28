const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { start, stop, visitor, makeUser, makeSong, outbox, PASSWORD } = require('./helpers/setup');

before(start);
after(stop);

const login = (email, password, who = visitor()) => who.post('/api/users/login').send({ email, password });

test('a new account is a normal user and never gets its password back', async () => {
  const res = await visitor().post('/api/users/register')
    .send({ username: 'newcomer', email: 'New@Example.com', password: PASSWORD, role: 'admin' });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.role, 'user');
  assert.ok(res.body.metadata.accessToken);
  assert.ok(!JSON.stringify(res.body).includes('$2'));

  const User = require('../models/user.Model');
  const saved = await User.findOne({ username: 'newcomer' }).select('+password');
  assert.equal(saved.role, 'user');
  assert.notEqual(saved.password, PASSWORD);
});

test('registration refuses weak passwords and bad emails', async () => {
  const send = (body) => visitor().post('/api/users/register').send({ username: 'someone', email: 'someone@example.com', password: PASSWORD, ...body });
  assert.equal((await send({ password: 'lowercase' })).status, 400);
  assert.equal((await send({ password: 'Ab!' })).status, 400);
  assert.equal((await send({ email: 'not-an-email' })).status, 400);
  assert.equal((await send({ username: '' })).status, 400);
});

test('an email or username can be used only once', async () => {
  const user = await makeUser();
  const sameEmail = await visitor().post('/api/users/register').send({ username: 'other', email: user.email, password: PASSWORD });
  const sameName = await visitor().post('/api/users/register').send({ username: user.username, email: 'other@example.com', password: PASSWORD });
  assert.equal(sameEmail.status, 400);
  assert.equal(sameName.status, 400);
});

test('the right password signs in and the token opens the profile', async () => {
  const user = await makeUser();
  const res = await login(user.email, PASSWORD);
  assert.equal(res.status, 200);
  const profile = await visitor().get('/api/users/profile/data').set('Authorization', `Bearer ${res.body.metadata.accessToken}`);
  assert.equal(profile.status, 200);
  assert.equal(profile.body.user.username, user.username);
});

test('a wrong password and an unknown email get the same answer', async () => {
  const user = await makeUser();
  const wrong = await login(user.email, 'Wrong!Pass1');
  const unknown = await login('nobody@example.com', PASSWORD);
  assert.equal(wrong.status, 400);
  assert.equal(unknown.status, 400);
  assert.deepEqual(wrong.body, unknown.body);
});

test('login does not accept a database query in place of an email or password', async () => {
  const user = await makeUser();
  assert.equal((await login({ $gt: '' }, PASSWORD)).status, 400);
  assert.equal((await login(user.email, { $gt: '' })).status, 400);
});

test('a deactivated account cannot sign in', async () => {
  const user = await makeUser('user', { isActive: false });
  assert.equal((await login(user.email, PASSWORD)).status, 403);
});

test('a suspended account is refused until the suspension ends', async () => {
  const now = await makeUser('user', { bannedUntil: new Date(Date.now() + 3600_000) });
  const past = await makeUser('user', { bannedUntil: new Date(Date.now() - 3600_000) });
  assert.equal((await visitor(now).get('/api/users/profile/data')).status, 403);
  assert.equal((await visitor(past).get('/api/users/profile/data')).status, 200);
});

test('missing, forged, expired and unsigned tokens are refused', async () => {
  const user = await makeUser();
  const payload = { id: user._id, username: user.username };
  const tokens = [
    jwt.sign(payload, 'another-secret'),
    jwt.sign(payload, process.env.ACCESS_SECRET, { expiresIn: -10 }),
    jwt.sign(payload, process.env.REFRESH_SECRET),
    jwt.sign(payload, '', { algorithm: 'none' }),
  ];
  assert.equal((await visitor().get('/api/users/profile/data')).status, 401);
  for (const token of tokens) {
    const res = await visitor().get('/api/users/profile/data').set('Authorization', `Bearer ${token}`);
    assert.equal(res.status, 401);
  }
});

test('login stops after 20 tries from one address', async () => {
  const one = visitor();
  const statuses = [];
  for (let i = 0; i < 21; i += 1) statuses.push((await login('nobody@example.com', 'Wrong!Pass1', one)).status);
  assert.deepEqual([...new Set(statuses.slice(0, 20))], [400]);
  assert.equal(statuses[20], 429);
  assert.equal((await login('nobody@example.com', 'Wrong!Pass1')).status, 400);
});

test('asking for a reset does not reveal which emails have an account', async () => {
  const user = await makeUser();
  outbox.length = 0;
  const known = await visitor().post('/api/users/forget-password').send({ email: user.email });
  const unknown = await visitor().post('/api/users/forget-password').send({ email: 'nobody@example.com' });
  assert.equal(known.status, 200);
  assert.equal(unknown.status, 200);
  assert.deepEqual(known.body, unknown.body);
  assert.deepEqual(outbox.map((mail) => mail.to), [user.email]);
});

test('a reset link changes the password once and then stops working', async () => {
  const user = await makeUser();
  outbox.length = 0;
  await visitor().post('/api/users/forget-password').send({ email: user.email });
  const resetToken = outbox[0].html.match(/resetToken=([\w.-]+)/)[1];
  const reset = (password) => visitor().post('/api/users/reset-password').send({ resetToken, password });

  assert.equal((await reset('Brand!New2')).status, 200);
  assert.equal((await reset('Another!New3')).status, 400);
  assert.equal((await login(user.email, PASSWORD)).status, 400);
  assert.equal((await login(user.email, 'Brand!New2')).status, 200);
});

test('a reset link made for one person does not work for another', async () => {
  const [mine, theirs] = [await makeUser(), await makeUser()];
  const resetToken = jwt.sign({ id: theirs._id }, process.env.RESET_SECRET + mine.password);
  const res = await visitor().post('/api/users/reset-password').send({ resetToken, password: 'Brand!New2' });
  assert.equal(res.status, 400);
  assert.equal((await login(theirs.email, PASSWORD)).status, 200);
});

test('changing a password needs the current one', async () => {
  const user = await makeUser();
  const change = (oldPassword, newPassword) => visitor(user).put('/api/users/change-password').send({ oldPassword, newPassword });
  assert.equal((await change('Wrong!Pass1', 'Brand!New2')).status, 400);
  assert.equal((await change(PASSWORD, 'Short1!')).status, 400);
  assert.equal((await change(PASSWORD, 'Brand!New2')).status, 200);
  assert.equal((await login(user.email, 'Brand!New2')).status, 200);
});

test("registering with a singer's name does not hand over their songs", async () => {
  const song = await makeSong(await makeUser('admin'), { singer: 'Famous Singer' });
  const res = await visitor().post('/api/users/register').send({ username: 'famoussinger', email: 'fan@example.com', password: PASSWORD });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.role, 'user');
  const Audio = require('../models/audio.Model');
  assert.equal(String((await Audio.findById(song._id)).uploadedBy), String(song.uploadedBy));
});

for (const [name, change] of [
  ['changing a password', (user) => visitor(user).put('/api/users/change-password').send({ oldPassword: PASSWORD, newPassword: 'Brand!New2' })],
  ['resetting a password', (user) => visitor().post('/api/users/reset-password').send({ resetToken: require('../utils/jwt').generateResetToken(user), password: 'Brand!New2' })],
  ['a new password from an admin', async (user) => visitor(await makeUser('admin')).put(`/api/admin/users/${user.username}`).send({ password: 'Brand!New2' })],
]) {
  test(`${name} signs out tokens made before it`, async () => {
    const user = await makeUser();
    const old = visitor(user);
    const refresh = require('../utils/jwt').generateRefreshToken(user);
    const song = await makeSong(user, { isPrivate: true });
    assert.equal((await old.get('/api/users/profile/data')).status, 200);
    assert.equal((await change(user)).status, 200);
    assert.equal((await old.get('/api/users/profile/data')).status, 401);
    assert.equal((await old.get(`/audios/stream/${song._id}`)).status, 404);
    assert.equal((await visitor().get('/api/users/profile/data').set('Cookie', `refreshToken=${refresh}`)).status, 401);
  });
}

test('the device that changes the password stays signed in', async () => {
  const user = await makeUser();
  const res = await visitor(user).put('/api/users/change-password').send({ oldPassword: PASSWORD, newPassword: 'Brand!New2' });
  const cookie = res.headers['set-cookie'].find((c) => c.startsWith('accessToken=')).split(';')[0];
  assert.equal((await visitor().get('/api/users/profile/data').set('Cookie', cookie)).status, 200);
});

test('tokens made before this update still work', async () => {
  const user = await makeUser();
  const User = require('../models/user.Model');
  await User.collection.updateOne({ _id: user._id }, { $unset: { tokenVersion: 1 } });
  const token = jwt.sign({ id: user._id, username: user.username }, process.env.ACCESS_SECRET, { expiresIn: '1h' });
  assert.equal((await visitor().get('/api/users/profile/data').set('Authorization', `Bearer ${token}`)).status, 200);
});
