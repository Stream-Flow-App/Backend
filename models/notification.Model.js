const { db } = require('../config/postgres');

const FIELDS = `id AS "_id", user_id AS "user", title, message, type, is_read AS "isRead", created_at AS "createdAt", updated_at AS "updatedAt"`;

exports.send = (client, userId, { title, message, type }) =>
  client.query('INSERT INTO notifications (user_id, title, message, type) VALUES ($1, $2, $3, $4)', [userId, title, message, type]);
exports.latest = async (userId) => (await db.query(`SELECT ${FIELDS} FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`, [userId])).rows;
exports.markRead = async (userId, id) =>
  (await db.query(`UPDATE notifications SET is_read = true, updated_at = now() WHERE id = $1 AND user_id = $2 RETURNING ${FIELDS}`, [String(id), userId])).rows[0] || null;
exports.markAllRead = (userId) => db.query('UPDATE notifications SET is_read = true, updated_at = now() WHERE user_id = $1 AND NOT is_read', [userId]);
