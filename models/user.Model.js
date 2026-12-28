const { normalizeEmail } = require('validator');
const { db, tx } = require('../config/postgres');
const { USER, setters, contains } = require('./fields');

const COLUMNS = {
  name: 'name', username: 'username', phone: 'phone', profileImg: 'profile_img', role: 'role',
  isActive: 'is_active', bannedUntil: 'banned_until', suspendedByAdmin: 'suspended_by_admin', lastLogin: 'last_login',
};
const low = (text) => String(text ?? '').trim().toLowerCase();
/** One way to write each address. john.doe@gmail.com and johndoe@gmail.com are the same inbox. */
const mailbox = (email) => normalizeEmail(low(email)) || low(email);
exports.mailbox = mailbox;

// The email and the password are only read where they are needed.
const one = async (where, values, secrets) => {
  const { rows } = await db.query(`SELECT ${USER}${secrets ? ', u.email, u.password' : ''} FROM users u WHERE ${where} LIMIT 1`, values);
  return rows[0] || null;
};

exports.byId = (id, { secrets } = {}) => one('u.id = $1', [String(id)], secrets);
exports.byUsername = (username) => one('u.username = $1', [low(username)]);
/** Only by email: a username may look like somebody else's email. Old accounts can have theirs stored as it was typed. */
exports.byEmail = (email, { secrets } = {}) => one('u.email IN ($1, $2) ORDER BY u.email = $1 DESC', [low(email), mailbox(email)], secrets);
/** The person, unless the session of their token has ended. Tokens from before sessions had an id carry none. */
exports.bySession = (id, sessionId) => one(
  'u.id = $1 AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM sessions s WHERE s.id = $2 AND s.user_id = u.id AND s.expires > now()))', [String(id), sessionId ?? null]);

exports.create = async ({ name, username, email, password, phone, profileImg, role }, client = db) => {
  const { rows } = await client.query(
    `INSERT INTO users AS u (name, username, email, password, phone, profile_img, role)
     VALUES ($1, $2, $3, $4, $5, COALESCE($6, 'No Profile Picture'), COALESCE($7, 'user'))
     RETURNING ${USER}, u.email`,
    [String(name).trim(), low(username), mailbox(email), password, phone, profileImg, role],
  );
  return rows[0];
};

exports.update = async (id, fields, client = db) => {
  const clean = { ...fields };
  if (clean.username !== undefined) clean.username = low(clean.username);
  const { sql, values } = setters(COLUMNS, clean, 2);
  const { rows } = await client.query(`UPDATE users u SET ${[...sql, 'updated_at = now()'].join(', ')} WHERE u.id = $1 RETURNING ${USER}`, [id, ...values]);
  return rows[0] || null;
};

/** Changes the password and signs out every device. */
exports.setPassword = (id, password, fields = {}, client = null) => {
  const change = async (c) => {
    await c.query('UPDATE users SET password = $2, token_version = token_version + 1 WHERE id = $1', [id, password]);
    await c.query('DELETE FROM sessions WHERE user_id = $1', [id]);
    return exports.update(id, fields, c);
  };
  return client ? change(client) : tx(change);
};

/** The person who is acting and the one it is about, as they are now. These changes wait for each other, so two admins cannot remove one another. */
exports.lockPair = async (client, actorId, username) => {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('streamflow-staff'))");
  const { rows } = await client.query(`SELECT ${USER}, u.email FROM users u WHERE u.id = $1 OR u.username = $2 FOR UPDATE`, [actorId, low(username)]);
  return { actor: rows.find((u) => u._id === actorId), target: rows.find((u) => u.username === low(username)) };
};

exports.forStaff = (username) => one('u.username = $1', [low(username)], true);

exports.totals = async () => (await db.query('SELECT (SELECT count(*) FROM users)::int AS users, (SELECT count(*) FROM songs)::int AS audios')).rows[0];

/** The staff's list of people, without the person who is looking. */
exports.list = async ({ roles, search, except, limit, skip }) => {
  const where = `u.role = ANY($1) AND u.id <> $2 AND ($3::text IS NULL OR u.username ILIKE $3 OR u.email ILIKE $3 OR u.name ILIKE $3)`;
  const values = [roles, except, search ? contains(search) : null];
  const [page, total] = await Promise.all([
    db.query(`SELECT ${USER}, u.email FROM users u WHERE ${where} ORDER BY u.created_at, u.id LIMIT $4 OFFSET $5`, [...values, limit, skip]),
    db.query(`SELECT count(*)::int AS n FROM users u WHERE ${where}`, values),
  ]);
  return { users: page.rows, total: total.rows[0].n };
};

exports.searchArtists = async (text, limit, skip) => {
  const { rows } = await db.query(
    `SELECT u.id AS "_id", u.name, u.username, u.profile_img AS "profileImg", u.created_at AS "createdAt", count(*) OVER ()::int AS total
     FROM users u WHERE u.role = 'artist' AND u.is_active AND (u.name ILIKE $1 OR u.username ILIKE $1)
     ORDER BY u.created_at DESC, u.id DESC LIMIT $2 OFFSET $3`,
    [contains(text), limit, skip],
  );
  return { total: rows[0]?.total ?? 0, items: rows.map(({ total, ...user }) => user) };
};

/** Accounts the start-up check looks at: the staff and the old demo artists. */
exports.forAdminCheck = async () => {
  const { rows } = await db.query(`SELECT u.id AS "_id", u.username, u.email, u.password, u.role FROM users u WHERE u.role IN ('admin', 'moderator') OR u.email LIKE '%@streamflow.com'`);
  return { admins: rows.filter((u) => u.role === 'admin'), others: rows.filter((u) => u.role !== 'admin') };
};
