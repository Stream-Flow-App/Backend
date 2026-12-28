const crypto = require('node:crypto');
const { db } = require('../config/postgres');

// "Remember me" lasts a week after the last visit. Without it the cookie ends with the browser, and the session a day later.
const LIFE = "now() + CASE WHEN remember THEN interval '7 days' ELSE interval '1 day' END";
// The token is long and random, so a fast hash is enough. Whoever reads the table cannot sign in with it.
const fingerprint = (token) => (typeof token === 'string' && token ? crypto.createHash('sha256').update(token).digest('hex') : null);

/** Starts a session and returns its id and refresh token. `replaces` is the token this browser had before. */
exports.create = async (userId, { remember, replaces, device, os, browser, ip }) => {
  const token = crypto.randomBytes(32).toString('base64url');
  const { rows } = await db.query(
    `WITH old AS (DELETE FROM sessions WHERE expires <= now() OR token = $8)
     INSERT INTO sessions (user_id, token, remember, expires, device, os, browser, ip)
     SELECT $1, $2, remember, ${LIFE}, $4, $5, $6, $7 FROM (SELECT $3::boolean AS remember) r RETURNING id`,
    [userId, fingerprint(token), !!remember, device, os, browser, ip, fingerprint(replaces)],
  );
  return { id: rows[0].id, token };
};

/** The session of this refresh token, which now lasts longer. Null when it ended. */
exports.renew = async (token) => {
  const { rows } = await db.query(
    `UPDATE sessions SET expires = ${LIFE}, used_at = now() WHERE token = $1 AND expires > now() RETURNING id, user_id AS "userId", remember`, [fingerprint(token)]);
  return rows[0] || null;
};

exports.active = async (userId) => (await db.query(
  `SELECT id, device, os, browser, ip, used_at AS "usedAt", expires FROM sessions WHERE user_id = $1 AND expires > now() ORDER BY used_at DESC`, [userId])).rows;

exports.isRemembered = async (id) => (await db.query('SELECT remember FROM sessions WHERE id = $1', [id])).rows[0]?.remember ?? false;
/** Ends the session with this id or this refresh token. */
exports.end = (id, token) => db.query('DELETE FROM sessions WHERE id = $1 OR token = $2', [id ?? null, fingerprint(token)]);
exports.remove = async (userId, id) => (await db.query('DELETE FROM sessions WHERE user_id = $1 AND id = $2', [userId, id])).rowCount > 0;
exports.removeOthers = async (userId, id) => (await db.query('DELETE FROM sessions WHERE user_id = $1 AND id IS DISTINCT FROM $2', [userId, id ?? null])).rowCount;
