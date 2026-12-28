const { db } = require('../config/postgres');

const WEEK = "now() + interval '7 days'";

/** One sign-in per device and address: signing in again replaces the old one. */
exports.save = async (userId, token, { device, os, browser, ip }) => {
  await db.query(
    `INSERT INTO sessions (user_id, token, expires, device, os, browser, ip) VALUES ($1, $2, ${WEEK}, $3, $4, $5, $6)
     ON CONFLICT (user_id, ip, device) DO UPDATE SET token = EXCLUDED.token, expires = EXCLUDED.expires, os = EXCLUDED.os, browser = EXCLUDED.browser`,
    [userId, token, device, os, browser, ip],
  );
  await db.query('DELETE FROM sessions WHERE user_id = $1 AND expires <= now()', [userId]);
};

exports.active = async (userId) =>
  (await db.query('SELECT id AS "_id", token, expires, device, os, browser, ip FROM sessions WHERE user_id = $1 AND expires > now() ORDER BY expires DESC', [userId])).rows;

exports.forDevice = async (userId, { ip, device }) =>
  (await db.query('SELECT id AS "_id", token FROM sessions WHERE user_id = $1 AND ip = $2 AND device = $3 AND expires > now()', [userId, ip, device])).rows[0] || null;

exports.extend = (id) => db.query(`UPDATE sessions SET expires = ${WEEK} WHERE id = $1`, [id]);
exports.removeDevice = (userId, { ip, device }) => db.query('DELETE FROM sessions WHERE user_id = $1 AND ip = $2 AND device = $3', [userId, ip, device]);
exports.removeAll = (userId) => db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
exports.remove = async (userId, id) => (await db.query('DELETE FROM sessions WHERE user_id = $1 AND id = $2', [userId, id])).rowCount > 0;
