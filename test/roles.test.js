const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, visitor, makeUser, makeSong } = require('./helpers/setup');

const people = {};
const ID = '0123456789abcdef01234567';

before(async () => {
  await start();
  for (const role of ['user', 'artist', 'moderator', 'admin']) people[role] = await makeUser(role);
});
after(stop);

// Open to moderators and admins.
const STAFF = [
  ['get', '/api/admin/stats'],
  ['get', '/api/admin/users'],
  ['get', '/api/admin/users/nobody'],
  ['delete', '/api/admin/users/nobody'],
  ['put', '/api/admin/users/nobody/ban'],
  ['get', '/api/admin/audios'],
  ['delete', `/api/admin/audios/${ID}`],
  ['get', '/api/admin/albums/pending'],
  ['patch', `/api/admin/album/${ID}/approve`],
  ['patch', `/api/admin/album/${ID}/reject`],
  ['get', '/api/moderation/audios/pending'],
  ['put', `/api/moderation/audios/${ID}/status`],
  ['get', '/api/applications/admin'],
  ['patch', `/api/applications/admin/${ID}/review`],
];

// Open to admins only.
const ADMIN = [
  ['get', '/api/admin/actions'],
  ['post', '/api/admin/user'],
  ['put', '/api/admin/users/nobody'],
  ['put', '/api/admin/users/nobody/role'],
];

for (const [method, path] of [...STAFF, ...ADMIN]) {
  test(`${method.toUpperCase()} ${path} is closed to visitors, listeners and artists`, async () => {
    assert.equal((await visitor()[method](path)).status, 401);
    assert.equal((await visitor(people.user)[method](path)).status, 403);
    assert.equal((await visitor(people.artist)[method](path)).status, 403);
  });
}

for (const [method, path] of STAFF) {
  test(`${method.toUpperCase()} ${path} lets staff through`, async () => {
    for (const role of ['moderator', 'admin']) {
      const { status } = await visitor(people[role])[method](path).send({});
      assert.ok(![401, 403, 500].includes(status), `${role} got ${status}`);
    }
  });
}

for (const [method, path] of ADMIN) {
  test(`${method.toUpperCase()} ${path} is for admins only`, async () => {
    assert.equal((await visitor(people.moderator)[method](path).send({})).status, 403);
    const { status } = await visitor(people.admin)[method](path).send({});
    assert.ok(![401, 403, 500].includes(status), `admin got ${status}`);
  });
}

test('a role change works at once, even with a token made before it', async () => {
  const user = await makeUser('moderator');
  const session = visitor(user);
  assert.equal((await session.get('/api/admin/users')).status, 200);
  assert.equal((await visitor(people.admin).put(`/api/admin/users/${user.username}/role`).send({ role: 'user' })).status, 200);
  assert.equal((await session.get('/api/admin/users')).status, 403);
});

test('a moderator cannot ban an admin or another moderator', async () => {
  const other = await makeUser('moderator');
  // For a moderator, admins do not exist
  for (const [target, status] of [[people.admin, 404], [other, 403]]) {
    const res = await visitor(people.moderator).put(`/api/admin/users/${target.username}/ban`).send({ durationHours: 24 });
    assert.equal(res.status, status);
  }
});

test('a banned person is locked out until the ban is lifted', async () => {
  const user = await makeUser();
  const session = visitor(user);
  const ban = (durationHours) => visitor(people.moderator).put(`/api/admin/users/${user.username}/ban`).send({ durationHours });
  assert.equal((await ban('forever')).status, 200);
  assert.equal((await session.get('/api/users/profile/data')).status, 403);
  assert.equal((await ban(0)).status, 200);
  assert.equal((await session.get('/api/users/profile/data')).status, 200);
});

test('editing your profile cannot change your role', async () => {
  const user = await makeUser();
  const res = await visitor(user).put('/api/users/profile').send({ name: 'New Name', role: 'admin' });
  assert.equal(res.status, 200);
  assert.equal(res.body.user.name, 'New Name');
  assert.equal(res.body.user.role, 'user');
});

test('an approved application makes the person an artist', async () => {
  const user = await makeUser();
  const session = visitor(user);
  assert.equal((await session.post('/api/applications/apply').send({ bio: 'I write songs about tests.' })).status, 201);
  const { application } = (await session.get('/api/applications/mine')).body;
  const review = await visitor(people.moderator).patch(`/api/applications/admin/${application._id}/review`).send({ status: 'approved' });
  assert.equal(review.status, 200);
  const User = require('../models/user.Model');
  assert.equal((await User.byId(user._id)).role, 'artist');
});

test('only the owner can delete a song, and only the owner or staff can edit it', async () => {
  const [owner, stranger] = [await makeUser('artist'), await makeUser('artist')];
  const song = await makeSong(owner);
  assert.equal((await visitor(stranger).put(`/audios/${song._id}`).send({ title: 'Mine now' })).status, 403);
  assert.equal((await visitor(stranger).delete(`/audios/${song._id}`)).status, 403);
  assert.equal((await visitor(people.moderator).put(`/audios/${song._id}`).send({ title: 'Fixed title' })).status, 200);
  assert.equal((await visitor(owner).delete(`/audios/${song._id}`)).status, 200);
});

test('a moderator cannot deactivate an admin or another moderator', async () => {
  const other = await makeUser('moderator');
  const user = await makeUser();
  const remove = (who, target) => visitor(who).delete(`/api/admin/users/${target.username}`);
  assert.equal((await remove(people.moderator, people.admin)).status, 404);
  assert.equal((await remove(people.moderator, other)).status, 403);
  assert.equal((await remove(people.moderator, user)).status, 200);
  assert.equal((await remove(people.admin, other)).status, 200);
});

test('a profile name that is too short or too long is refused politely', async () => {
  const session = visitor(await makeUser());
  for (const bad of [{ name: 'a' }, { name: 'x'.repeat(51) }, { username: 'a' }, { username: 'x'.repeat(21) }]) {
    assert.equal((await session.put('/api/users/profile').send(bad)).status, 400);
  }
  assert.equal((await session.put('/api/users/profile').send({ name: ['a'], phone: 5 })).status, 200);
});

test('a message from the staff reaches only the person it is for', async () => {
  const [artist, other] = [await makeUser('artist'), await makeUser('artist')];
  const song = await makeSong(artist, { status: 'pending' });
  await visitor(people.moderator).put(`/api/moderation/audios/${song._id}/status`).send({ status: 'rejected' });
  assert.equal((await visitor(artist).get('/api/notifications')).body.notifications.length, 1);
  assert.equal((await visitor(other).get('/api/notifications')).body.notifications.length, 0);
});
