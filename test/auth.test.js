const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { start, stop, visitor, makeUser, makeSong, outbox, PASSWORD } = require('./helpers/setup');

before(start);
after(stop);

const login = (email, password, who = visitor(), extra = {}) => who.post('/api/users/login').send({ email, password, ...extra });
/** The cookies a browser would hold after this answer. */
const cookiesOf = (res) => Object.fromEntries((res.headers['set-cookie'] || []).map((c) => c.split(';')[0].split('=')));
const lineOf = (res, name) => res.headers['set-cookie'].find((c) => c.startsWith(`${name}=`));
const profile = (cookies, who = visitor()) => who.get('/api/users/profile/data').set('Cookie', Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '));
const expired = (user) => jwt.sign({ id: user._id, version: 0 }, process.env.ACCESS_SECRET, { expiresIn: -10 });

test('a new account is a normal user and never gets its password back', async () => {
  const res = await visitor().post('/api/users/register')
    .send({ username: 'newcomer', email: 'New@Example.com', password: PASSWORD, role: 'admin' });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.role, 'user');
  assert.ok(res.body.metadata.accessToken);
  assert.ok(!JSON.stringify(res.body).includes('$2'));

  const saved = await require('../models/user.Model').byEmail('new@example.com', { secrets: true });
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
    jwt.sign(payload, process.env.RESET_SECRET),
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
  assert.equal(String((await require('../models/song.Model').byId(song._id)).uploadedBy), String(song.uploadedBy));
});

for (const [name, change] of [
  ['changing a password', (user) => visitor(user).put('/api/users/change-password').send({ oldPassword: PASSWORD, newPassword: 'Brand!New2' })],
  ['resetting a password', (user) => visitor().post('/api/users/reset-password').send({ resetToken: require('../utils/jwt').generateResetToken(user), password: 'Brand!New2' })],
  ['a new password from an admin', async (user) => visitor(await makeUser('admin')).put(`/api/admin/users/${user.username}`).send({ password: 'Brand!New2' })],
]) {
  test(`${name} signs out tokens made before it`, async () => {
    const user = await makeUser();
    const old = visitor(user);
    const refresh = cookiesOf(await login(user.email, PASSWORD)).refreshToken;
    assert.equal((await visitor().get('/api/users/profile/data').set('Cookie', `refreshToken=${refresh}`)).status, 200);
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
  const token = jwt.sign({ id: user._id, username: user.username }, process.env.ACCESS_SECRET, { expiresIn: '1h' });
  assert.equal((await visitor().get('/api/users/profile/data').set('Authorization', `Bearer ${token}`)).status, 200);
});

// ---- staying signed in, and signing out ----

test('after the hour is over, the browser gets a new token by itself', async () => {
  const user = await makeUser();
  const { refreshToken } = cookiesOf(await login(user.email, PASSWORD, visitor(), { remember: 'on' }));
  for (const old of [{}, { accessToken: expired(user) }]) {
    const res = await profile({ ...old, refreshToken }); // another address each time, as on a phone
    assert.equal(res.status, 200);
    assert.equal((await profile({ accessToken: cookiesOf(res).accessToken })).status, 200);
  }
  assert.equal((await profile({ accessToken: expired(user) })).status, 401);
  assert.equal((await profile({ refreshToken: 'made-up' })).status, 401);
});

test('pages open to visitors also renew the sign-in', async () => {
  const user = await makeUser();
  const song = await makeSong(user, { isPrivate: true });
  const { refreshToken } = cookiesOf(await login(user.email, PASSWORD));
  const res = await visitor().get(`/audios/stream/${song._id}`).set('Cookie', `refreshToken=${refreshToken}`).redirects(0);
  assert.notEqual(res.status, 404);
  assert.equal((await visitor().get(`/audios/stream/${song._id}`).redirects(0)).status, 404);
});

test('"remember me" keeps the cookies for a week, and without it they end with the browser', async () => {
  const user = await makeUser();
  const yes = await login(user.email, PASSWORD, visitor(), { remember: 'on' });
  const no = await login(user.email, PASSWORD);
  assert.match(lineOf(yes, 'refreshToken'), /Max-Age=604800/);
  for (const name of ['accessToken', 'refreshToken']) {
    assert.doesNotMatch(lineOf(no, name), /Max-Age|Expires/);
    for (const res of [yes, no]) assert.match(lineOf(res, name), /HttpOnly/);
  }
  const renewed = await profile({ refreshToken: cookiesOf(no).refreshToken });
  assert.doesNotMatch(lineOf(renewed, 'accessToken'), /Max-Age|Expires/);
});

test('an ended session cannot be renewed, and the database does not hold the token itself', async () => {
  const { db } = require('../config/postgres');
  const user = await makeUser();
  const { refreshToken, accessToken } = cookiesOf(await login(user.email, PASSWORD));
  const { rows } = await db.query('SELECT token FROM sessions WHERE user_id = $1', [user._id]);
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].token, refreshToken);
  assert.equal((await profile({ refreshToken: rows[0].token })).status, 401);
  await db.query('UPDATE sessions SET expires = now() WHERE user_id = $1', [user._id]);
  assert.equal((await profile({ refreshToken })).status, 401);
  assert.equal((await profile({ accessToken })).status, 401);
});

test('signing out stops the token at once, on this device only', async () => {
  const user = await makeUser();
  const [here, there] = [cookiesOf(await login(user.email, PASSWORD)), cookiesOf(await login(user.email, PASSWORD))];
  const out = await visitor().get('/api/users/logout').set('Cookie', `accessToken=${here.accessToken}; refreshToken=${here.refreshToken}`);
  assert.equal(out.status, 200);
  assert.deepEqual(cookiesOf(out), { accessToken: '', refreshToken: '' });
  assert.equal((await profile({ accessToken: here.accessToken })).status, 401);
  assert.equal((await profile({ refreshToken: here.refreshToken })).status, 401);
  assert.equal((await profile(there)).status, 200);
});

test('signing out also works after the hour is over', async () => {
  const user = await makeUser();
  const { refreshToken } = cookiesOf(await login(user.email, PASSWORD));
  await visitor().get('/api/users/logout').set('Cookie', `refreshToken=${refreshToken}`);
  assert.equal((await profile({ refreshToken })).status, 401);
});

test('two browsers behind one address have a session each, and can be signed out from the list', async () => {
  const [user, other] = [await makeUser(), await makeUser()];
  const home = visitor();
  const from = (agent) => home.post('/api/users/login').set('User-Agent', agent).send({ email: user.email, password: PASSWORD });
  const edge = cookiesOf(await from('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36 Edg/140.0'));
  const phone = cookiesOf(await from('Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140.0 Mobile Safari/537.36'));
  const iphone = cookiesOf(await from('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Version/19.0 Mobile/15E148 Safari/604.1'));
  const as = (cookies, call) => call.set('Cookie', `accessToken=${cookies.accessToken}`);

  const { sessions } = (await as(edge, visitor().get('/api/users/sessions'))).body;
  assert.deepEqual(sessions.map((s) => `${s.device} ${s.os} ${s.browser} ${s.isCurrent}`).sort(),
    ['Desktop Windows Edge true', 'Mobile Android Chrome false', 'Mobile iOS Safari false']);
  assert.ok(!JSON.stringify(sessions).includes('token'));

  const { id } = sessions.find((s) => s.os === 'Android');
  assert.equal((await visitor(other).delete(`/api/users/sessions/${id}`)).status, 404);
  assert.equal((await as(edge, visitor().delete(`/api/users/sessions/${id}`))).status, 200);
  assert.equal((await profile(phone)).status, 401);
  assert.equal((await profile(iphone)).status, 200);

  assert.equal((await as(edge, visitor().delete('/api/users/sessions'))).body.count, 1);
  assert.equal((await profile(iphone)).status, 401);
  assert.equal((await profile(edge)).status, 200);
  assert.equal((await visitor().get('/api/users/sessions')).status, 401);
});

test('signing in as somebody else really changes the account', async () => {
  const [a, b] = [await makeUser(), await makeUser()];
  const old = cookiesOf(await login(a.email, PASSWORD));
  const signIn = (email, password) => visitor().post('/api/users/login').set('Cookie', `accessToken=${old.accessToken}; refreshToken=${old.refreshToken}`).send({ email, password });
  assert.equal((await signIn(b.email, 'Wrong!Pass1')).status, 400);
  assert.equal((await profile(old)).status, 200);
  const res = await signIn(b.email, PASSWORD);
  assert.equal(res.body.data.username, b.username);
  assert.equal((await profile(cookiesOf(res))).body.user.username, b.username);
  assert.equal((await profile(old)).status, 401);
});

test('a suspended person is told when signing in, and their session does not renew', async () => {
  const user = await makeUser();
  const { refreshToken } = cookiesOf(await login(user.email, PASSWORD));
  await require('../models/user.Model').update(user._id, { bannedUntil: new Date(Date.now() + 3600_000) });
  const res = await login(user.email, PASSWORD);
  assert.equal(res.status, 403);
  assert.equal(res.headers['set-cookie'], undefined);
  assert.equal((await login(user.email, 'Wrong!Pass1')).status, 400);
  const renewed = await profile({ refreshToken });
  assert.equal(renewed.status, 403);
  assert.equal(renewed.headers['set-cookie'], undefined);
});

// ---- passwords and emails ----

test('a weak password is refused everywhere a password is chosen', async () => {
  const [user, admin] = [await makeUser(), await makeUser('admin')];
  const resetToken = require('../utils/jwt').generateResetToken(user);
  for (const weak of ['a', 'Short1!', 'alllowercase!', 'NoSymbol123', `Long!${'x'.repeat(60)}`, { $ne: '' }]) {
    const tries = await Promise.all([
      visitor().post('/api/users/register').send({ username: 'weakling', email: 'weak@example.com', password: weak }),
      visitor().post('/api/users/reset-password').send({ resetToken, password: weak }),
      visitor(user).put('/api/users/change-password').send({ oldPassword: PASSWORD, newPassword: weak }),
      visitor(admin).post('/api/admin/user').send({ name: 'Weak', username: 'weakling', email: 'weak@example.com', password: weak }),
      visitor(admin).put(`/api/admin/users/${user.username}`).send({ password: weak }),
    ]);
    assert.deepEqual(tries.map((r) => r.status), [400, 400, 400, 400, 400], JSON.stringify(weak));
    for (const r of tries) assert.match(r.body.message, /^Password must/);
  }
  assert.equal((await visitor(admin).put(`/api/admin/users/${user.username}`).send({ name: 'Only a name' })).status, 200);
  assert.equal((await login(user.email, PASSWORD)).status, 200);
});

test("a username that looks like somebody's email does not get in their way", async () => {
  const send = (username, email, password) => visitor().post('/api/users/register').send({ username, email, password });
  assert.equal((await send('owner@mail.co', 'stranger@example.com', 'Strange!Pass1')).status, 201);
  assert.equal((await send('realowner', 'owner@mail.co', PASSWORD)).status, 201);
  assert.equal((await login('owner@mail.co', PASSWORD)).body.data.username, 'realowner');
  assert.equal((await login('owner@mail.co', 'Strange!Pass1')).status, 400);
  outbox.length = 0;
  await visitor().post('/api/users/forget-password').send({ email: 'owner@mail.co' });
  assert.deepEqual(outbox.map((mail) => mail.to), ['owner@mail.co']);
});

test('a Gmail address with dots signs in, whoever made the account', async () => {
  const { db } = require('../config/postgres');
  const admin = await makeUser('admin');
  const made = await visitor(admin).post('/api/admin/user').send({ name: 'Dot', username: 'dotted', email: 'Jane.Dot@gmail.com', password: PASSWORD });
  assert.equal(made.status, 201);
  for (const email of ['jane.dot@gmail.com', 'janedot@gmail.com']) assert.equal((await login(email, PASSWORD)).status, 200);
  const old = await makeUser();
  await db.query("UPDATE users SET email = 'old.style@gmail.com' WHERE id = $1", [old._id]);
  assert.equal((await login('old.style@gmail.com', PASSWORD)).body.data.username, old.username);
});

test('an unknown email costs as much checking as a wrong password', async (t) => {
  const compare = t.mock.method(require('../utils/hash'), 'comparePassword');
  await login('nobody@example.com', PASSWORD);
  assert.equal(compare.mock.callCount(), 1);
  assert.equal(require('bcrypt').getRounds(compare.mock.calls[0].arguments[1]), 10);
});

test('the reset answer does not wait for the email, or reveal that it failed', async (t) => {
  const user = await makeUser();
  const log = t.mock.method(console, 'error', () => {});
  t.after(() => { delete outbox.trouble; });
  const ask = () => visitor().post('/api/users/forget-password').send({ email: user.email });
  outbox.trouble = () => new Promise(() => {}); // never arrives
  assert.equal((await ask()).status, 200);
  outbox.trouble = () => Promise.reject(new Error('mail server is down'));
  assert.equal((await ask()).status, 200);
  assert.ok(log.mock.calls.some((c) => c.arguments.includes('mail server is down')));
});

test('signing in gives the name the person chose', async () => {
  const user = await makeUser('user', { name: 'My Real Name' });
  assert.equal((await login(user.email, PASSWORD)).body.data.name, 'My Real Name');
});
