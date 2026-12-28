// What the staff may do, what they may not, and what is written down about it.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, visitor, makeUser, makeSong, PASSWORD } = require('./helpers/setup');

let admin, mod, User, db;
const on = (who, user, what = '') => (body, method = 'put') => visitor(who)[method](`/api/admin/users/${user.username}${what}`).send(body);
const ban = (who, user, durationHours) => on(who, user, '/ban')({ durationHours });
const role = (who, user, name) => on(who, user, '/role')({ role: name });
const now = (user) => User.byId(user._id);
const log = async () => (await db.query('SELECT action, target_name AS name, details, staff_id AS staff FROM staff_actions ORDER BY created_at DESC, id DESC')).rows;
const messages = async (user) => (await visitor(user).get('/api/notifications')).body.notifications;
const review = (who, song, status, reason) => visitor(who).put(`/api/moderation/audios/${song._id}/status`).send({ status, reason });
const makeAlbum = (owner, songs = [], fields = {}) => require('../models/album.Model').create(owner._id, { name: `Album of ${owner.username}`, isPublic: true, status: 'approved', ...fields }, songs.map((s) => s._id));
const apply = async (user, extra = {}) => {
  const res = await visitor(user).post('/api/applications/apply').send({ bio: 'I would like to be an artist here.', ...extra });
  return { status: res.status, application: res.body.application };
};
const answer = (who, application, status, reviewNotes) => visitor(who).patch(`/api/applications/admin/${application._id}/review`).send({ status, reviewNotes });

before(async () => {
  await start();
  User = require('../models/user.Model');
  ({ db } = require('../config/postgres'));
  [admin, mod] = [await makeUser('admin'), await makeUser('moderator')];
});
beforeEach(() => db.query('DELETE FROM staff_actions'));
after(stop);

// ---- there is always an admin
test('nobody on the staff can ban, deactivate or demote themselves', async () => {
  for (const who of [admin, mod]) {
    assert.equal((await ban(who, who, 'forever')).status, 400);
    assert.equal((await on(who, who)({}, 'delete')).status, 400);
  }
  assert.equal((await role(admin, admin, 'user')).status, 400);
  assert.deepEqual([(await now(admin)).role, (await now(admin)).isActive], ['admin', true]);
});

test('two admins who demote each other at the same moment leave one admin', async () => {
  for (let i = 0; i < 5; i += 1) {
    const [a, b] = [await makeUser('admin'), await makeUser('admin')];
    const statuses = (await Promise.all([role(a, b, 'user'), role(b, a, 'user')])).map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 403]);
    assert.deepEqual([(await now(a)).role, (await now(b)).role].sort(), ['admin', 'user']);
  }
});

// ---- bans
test('a moderator cannot change what an admin decided, but can lift their own ban', async () => {
  const user = await makeUser();
  for (const hours of ['forever', 24]) {
    assert.equal((await ban(admin, user, hours)).status, 200);
    for (const next of [0, 1, 'forever']) assert.equal((await ban(mod, user, next)).status, 403);
    assert.equal((await on(mod, user)({}, 'delete')).status, 403);
    assert.equal((await ban(admin, user, 0)).status, 200);
  }
  assert.equal((await ban(mod, user, 'forever')).status, 200);
  assert.equal((await ban(mod, user, 0)).status, 200);
  assert.equal((await now(user)).isActive, true);
});

test('once an admin\'s ban is over, moderators may act again', async () => {
  const user = await makeUser();
  await User.update(user._id, { bannedUntil: new Date(Date.now() - 1000), suspendedByAdmin: true });
  assert.equal((await ban(mod, user, 1)).status, 200);
});

test('a short ban does not open a deactivated account', async () => {
  const user = await makeUser();
  await on(mod, user)({}, 'delete');
  assert.equal((await ban(mod, user, 24)).status, 409);
  assert.equal((await now(user)).isActive, false);
});

for (const value of ['abc', '5; x', '', -5, 1.5, 1e12, true, {}, [], undefined]) {
  test(`a ban of ${JSON.stringify(value)} is refused and changes nothing`, async () => {
    const user = await makeUser();
    await ban(admin, user, 24);
    const { bannedUntil } = await now(user);
    assert.equal((await ban(admin, user, value)).status, 400);
    assert.deepEqual((await now(user)).bannedUntil, bannedUntil);
  });
}

test('hours may come as text, and null or 0 lifts a ban', async () => {
  const user = await makeUser();
  assert.equal((await ban(mod, user, '24')).status, 200);
  const left = (await now(user)).bannedUntil - Date.now();
  assert.ok(left > 23.9 * 3600_000 && left <= 24 * 3600_000);
  for (const lift of [null, 0, '0']) {
    await ban(mod, user, 5);
    assert.equal((await ban(mod, user, lift)).status, 200);
    assert.equal((await now(user)).bannedUntil, null);
  }
});

// ---- accounts
test('an admin can make somebody an artist and take it back', async () => {
  const user = await makeUser();
  for (const name of ['artist', 'user']) {
    assert.equal((await role(admin, user, name)).status, 200);
    assert.equal((await now(user)).role, name);
  }
  for (const bad of ['king', '', null, undefined]) assert.equal((await role(admin, user, bad)).status, 400);
});

test('a role is changed in one place only', async () => {
  const user = await makeUser();
  assert.equal((await on(admin, user)({ role: 'admin' })).status, 400);
  assert.equal((await now(user)).role, 'user');
});

test('what an admin types about a person is checked', async () => {
  const user = await makeUser();
  for (const bad of [{ name: 'a' }, { username: 'x'.repeat(300) }, { username: { a: 1 } }, { name: ['a', 'b'] }, { phone: 5 }, { password: 'short' }, { profileImg: 'javascript:alert(1)' }]) {
    assert.equal((await on(admin, user)(bad)).status, 400, JSON.stringify(bad));
  }
  const good = { name: 'New One', username: 'brandnew', email: 'brandnew@example.com', password: PASSWORD };
  for (const bad of [{ email: 'not-an-email' }, { name: 'N' }, { username: 'x'.repeat(21) }, { role: 'king' }, { password: undefined }]) {
    assert.equal((await visitor(admin).post('/api/admin/user').send({ ...good, ...bad })).status, 400, JSON.stringify(bad));
  }
  const made = await visitor(admin).post('/api/admin/user').send({ ...good, role: 'moderator' });
  assert.deepEqual([made.status, made.body.user.role, made.body.user.email], [201, 'moderator', 'brandnew@example.com']);
  assert.equal((await visitor(admin).post('/api/admin/user').send(good)).status, 400);
});

test('an admin can empty a phone number, and leaving it out keeps it', async () => {
  const user = await makeUser('user', { phone: '+20 100' });
  await on(admin, user)({ name: 'Other Name' });
  assert.equal((await now(user)).phone, '+20 100');
  await on(admin, user)({ phone: '' });
  assert.equal((await now(user)).phone, null);
});

test('moderators do not find admins, and phone numbers are for admins', async () => {
  const user = await makeUser('user', { phone: '+20 111' });
  const see = async (who, target) => (await visitor(who).get(`/api/admin/users/${target.username}`));
  assert.equal((await see(mod, admin)).status, 404);
  assert.equal((await see(admin, admin)).status, 200);
  assert.equal((await see(admin, user)).body.user.phone, '+20 111');
  const listed = (await visitor(mod).get(`/api/admin/users?search=${user.username}`)).body.users[0];
  for (const seen of [(await see(mod, user)).body.user, listed]) {
    assert.equal(seen.email, user.email);
    assert.deepEqual(['phone', 'tokenVersion', 'password'].filter((key) => key in seen), []);
  }
});

test('the overview counts everybody', async () => {
  const { rows: [real] } = await db.query('SELECT (SELECT count(*)::int FROM users) AS users, (SELECT count(*)::int FROM songs) AS audios');
  assert.deepEqual((await visitor(mod).get('/api/admin/stats')).body, real);
});

test('a published password is refused, and locks a moderator who still has it', async () => {
  const user = await makeUser('moderator');
  assert.equal((await on(admin, user)({ password: 'Password@123' })).status, 400);
  await User.setPassword(user._id, await require('../utils/hash').hashPassword('Password@123'));
  const { warn } = console;
  console.warn = () => {};
  try { await require('../config/admin')(); } finally { console.warn = warn; }
  assert.equal((await visitor().post('/api/users/login').send({ email: user.email, password: 'Password@123' })).status, 400);
  const other = await visitor().post('/api/users/login').send({ email: mod.email, password: PASSWORD });
  assert.equal(other.status, 200);
});

// ---- applications
test('approving never takes a staff role away, but rejecting still works', async () => {
  for (const staffRole of ['moderator', 'admin']) {
    const user = await makeUser();
    const { application } = await apply(user);
    await User.update(user._id, { role: staffRole });
    assert.equal((await answer(admin, application, 'approved')).status, 409);
    assert.equal((await now(user)).role, staffRole);
    assert.equal((await answer(admin, application, 'rejected')).status, 200);
  }
});

test('only listeners apply, and nobody answers their own application', async () => {
  for (const name of ['artist', 'moderator', 'admin']) assert.equal((await apply(await makeUser(name))).status, 400);
  const user = await makeUser();
  const { application } = await apply(user);
  await User.update(user._id, { role: 'moderator' });
  assert.equal((await answer({ ...user, role: 'moderator' }, application, 'rejected')).status, 403);
});

test('an application is answered once, also when two people answer together', async () => {
  const user = await makeUser();
  const { application } = await apply(user);
  const statuses = (await Promise.all([answer(mod, application, 'approved'), answer(admin, application, 'rejected')])).map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 409]);
  assert.equal((await messages(user)).length, 1);
  assert.equal((await answer(admin, application, 'rejected')).status, 409);
  const mine = (await visitor(user).get('/api/applications/mine')).body.application;
  assert.equal((await now(user)).role, mine.status === 'approved' ? 'artist' : 'user');
});

test('links in an application can only be web links', async () => {
  for (const link of ['javascript:alert(1)', 'data:text/html,x', 'ftp://example.com', 'nothing']) {
    assert.equal((await apply(await makeUser(), { portfolioLinks: { soundcloud: link } })).status, 400, link);
  }
  const { application } = await apply(await makeUser(), { portfolioLinks: { soundcloud: 'soundcloud.com/me', spotify: '' } });
  assert.equal(application.portfolioLinks.soundcloud, 'https://soundcloud.com/me');
});

// ---- songs and albums
test('a moderator has no power over what admins and other moderators made', async () => {
  const other = await makeUser('moderator');
  for (const owner of [admin, other]) {
    const song = await makeSong(owner, { status: 'pending' });
    const album = await makeAlbum(owner, [song], { status: 'pending' });
    const M = visitor(mod);
    assert.equal((await M.get('/api/moderation/audios/pending')).body.audios.some((s) => s._id === song._id), false);
    assert.equal((await M.get('/api/admin/albums/pending')).body.albums.some((a) => a._id === album._id), false);
    const tries = [
      review(mod, song, 'approved'), M.delete(`/api/admin/audios/${song._id}`), M.put(`/audios/${song._id}`).send({ title: 'Mine' }),
      M.patch(`/api/admin/album/${album._id}/approve`), M.put(`/api/albums/${album._id}`).send({ name: 'Mine' }), M.delete(`/api/albums/${album._id}/songs/${song._id}`),
    ];
    for (const [i, res] of (await Promise.all(tries)).entries()) assert.equal(res.status, 403, `try ${i}`);
    assert.equal((await visitor(admin).get('/api/moderation/audios/pending')).body.audios.some((s) => s._id === song._id), true);
    assert.equal((await review(admin, song, 'approved')).status, 200);
  }
});

test('an artist is told about the answer and the reason, once', async () => {
  const artist = await makeUser('artist');
  const song = await makeSong(artist, { status: 'pending' });
  await review(mod, song, 'rejected', '  Too quiet  ');
  await review(mod, song, 'rejected', 'Again');
  const sent = await messages(artist);
  assert.equal(sent.length, 1);
  assert.match(sent[0].message, /not approved\. Reason: Too quiet$/);
  await review(mod, song, 'approved');
  assert.equal((await messages(artist)).length, 2);
});

test('an artist is told about an album, and about the edit of one', async () => {
  const artist = await makeUser('artist');
  const album = await makeAlbum(artist, [await makeSong(artist)], { status: 'pending' });
  const decide = (what, body = {}) => visitor(mod).patch(`/api/admin/album/${album._id}/${what}`).send(body);
  assert.equal((await decide('approve')).status, 200);
  await visitor(artist).put(`/api/albums/${album._id}`).send({ name: 'Second name' });
  assert.equal((await decide('reject', { reason: 'Rude name' })).status, 200);
  const texts = (await messages(artist)).map((m) => m.message).sort();
  assert.equal(texts.length, 2);
  assert.ok(texts.some((t) => /^Your edit of "Second name" was not approved\. Reason: Rude name$/.test(t)), texts.join(' | '));
  const listed = (await visitor().get('/api/albums/public')).body.albums.find((a) => a._id === album._id);
  assert.equal(listed.name, album.name);
});

test('staff who edit their own song keep it public', async () => {
  const song = await makeSong(mod);
  assert.equal((await visitor(mod).put(`/audios/${song._id}`).send({ title: 'Better' })).body.audio.status, 'approved');
});

test('songs, albums and playlists of a closed account are hidden, and come back', async () => {
  const [artist, fan] = [await makeUser('artist'), await makeUser()];
  const song = await makeSong(artist, { title: 'Vanishing tune' });
  const album = await makeAlbum(artist, [song], { name: 'Vanishing album' });
  const F = visitor(fan);
  await F.post(`/api/users/favorites/${song._id}`);
  const saved = (await F.post('/api/playlists').send({ name: 'x', originalId: album._id })).body.playlist;
  const own = (await F.post('/api/playlists').send({ name: 'My mix', audio: [song._id] })).body.playlist;
  assert.ok(saved && own);
  const seen = async () => {
    const G = visitor();
    const search = (await G.get('/audios/search?q=Vanishing&x=' + Math.random())).body;
    return {
      list: (await G.get('/audios?limit=100')).body.audios.some((s) => s._id === song._id),
      stream: (await G.get(`/audios/stream/${song._id}`).redirects(0)).status !== 404,
      albums: (await G.get('/api/albums/public')).body.albums.some((a) => a._id === album._id),
      album: (await G.get(`/api/albums/${album._id}`)).status === 200,
      favourites: (await F.get('/api/users/favorites')).body.favorites.length === 1,
      mix: (await F.get(`/api/playlists/${own._id}`)).body.playlist.audio.length === 1,
      artist: (await G.get(`/api/users/public/${artist.username}`)).status === 200,
      search,
    };
  };
  const all = (value) => ({ list: value, stream: value, albums: value, album: value, favourites: value, mix: value, artist: value });
  const plain = ({ search, ...rest }) => rest;
  assert.deepEqual(plain(await seen()), all(true));
  await ban(admin, artist, 24);
  assert.deepEqual(plain(await seen()), all(true)); // a short ban stops the person, not the music
  await ban(admin, artist, 'forever');
  assert.deepEqual(plain(await seen()), all(false));
  const Song = require('../models/song.Model');
  assert.equal((await Song.public({ text: 'Vanishing' }, { limit: 10, skip: 0 })).total, 0);
  assert.equal((await visitor(mod).get(`/audios/stream/${song._id}`).redirects(0)).status, 302); // the staff can still check it
  await ban(admin, artist, 0);
  assert.deepEqual(plain(await seen()), all(true));
});

// ---- the record
test('every action is written down with who, whom and why', async () => {
  const [user, artist, applicant] = [await makeUser(), await makeUser('artist'), await makeUser()];
  const [song, other] = [await makeSong(artist, { status: 'pending' }), await makeSong(artist)];
  const album = await makeAlbum(artist, [other], { status: 'pending' });
  const list = (await visitor(user).post('/api/playlists').send({ name: 'Theirs', isPublic: true })).body.playlist;
  const { application } = await apply(applicant);
  const A = visitor(admin);
  const steps = [
    [ban(admin, user, 24), 'ban_user', user.username, { hours: 24 }],
    [ban(admin, user, 0), 'unban_user', user.username, {}],
    [on(admin, user)({}, 'delete'), 'deactivate_user', user.username, {}],
    [role(admin, user, 'artist'), 'change_role', user.username, { from: 'user', to: 'artist' }],
    [on(admin, user)({ name: 'Renamed', password: PASSWORD }), 'edit_user', user.username, { changed: ['name', 'password'] }],
    [A.post('/api/admin/user').send({ name: 'Made', username: 'madeone', email: 'madeone@example.com', password: PASSWORD }), 'create_user', 'madeone', { role: 'user' }],
    [answer(admin, application, 'rejected', 'Too short'), 'reject_application', applicant.username, { reason: 'Too short' }],
    [review(admin, song, 'approved'), 'approve_song', song.title, {}],
    [A.put(`/audios/${other._id}`).send({ title: 'Edited' }), 'edit_song', other.title, {}],
    [A.delete(`/api/admin/audios/${song._id}`).send({ reason: 'Copyright' }), 'delete_song', song.title, { reason: 'Copyright' }],
    [A.patch(`/api/admin/album/${album._id}/approve`), 'approve_album', album.name, {}],
    [A.put(`/api/albums/${album._id}`).send({ name: 'Edited album' }), 'edit_album', album.name, {}],
    [A.put(`/api/playlists/${list._id}`).send({ name: 'Edited list' }), 'edit_playlist', 'Theirs', {}],
  ];
  for (const [call, action, name, details] of steps) {
    const { status } = await call;
    assert.ok(status < 300, `${action} got ${status}`);
    assert.deepEqual((await log())[0], { action, name, details, staff: admin._id });
  }
  assert.equal((await log()).length, steps.length);
  assert.ok(!JSON.stringify(await log()).includes(PASSWORD));

  const { body } = await A.get('/api/admin/actions?limit=2');
  assert.deepEqual([body.totalActions, body.totalPages, body.actions.length], [steps.length, 7, 2]);
  assert.deepEqual([body.actions[0].staff, body.actions[0].action, body.actions[0].targetName], [admin.username, 'edit_playlist', 'Theirs']);
});

test('a refused or failed action leaves no record, and one\'s own things are not logged', async () => {
  const song = await makeSong(admin);
  await visitor(admin).put(`/audios/${song._id}`).send({ title: 'Mine' });
  await ban(mod, admin, 24);
  await ban(admin, admin, 24);
  await review(mod, song, 'rejected');
  assert.deepEqual(await log(), []);
  // The record cannot be written, so the change does not happen either
  const user = await makeUser();
  await db.query("ALTER TABLE staff_actions ADD CONSTRAINT full_up CHECK (action <> 'ban_user')");
  const { error } = console;
  console.error = () => {};
  try { assert.equal((await ban(admin, user, 24)).status, 500); } finally {
    console.error = error;
    await db.query('ALTER TABLE staff_actions DROP CONSTRAINT full_up');
  }
  assert.equal((await now(user)).bannedUntil, null);
});
