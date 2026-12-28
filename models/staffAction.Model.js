const { db } = require('../config/postgres');

/** Writes down what somebody of the staff did. `client` is the transaction of the change itself, so neither exists without the other. */
exports.record = (client, staff, action, target, details = {}) => client.query(
  'INSERT INTO staff_actions (staff_id, action, target_type, target_id, target_name, details) VALUES ($1, $2, $3, $4, $5, $6)',
  [staff._id, action, target.type, target._id, target.name, details]);

exports.latest = async ({ limit, skip }) => {
  const [page, total] = await Promise.all([
    db.query(
      `SELECT a.id AS "_id", a.action, a.target_type AS "targetType", a.target_id AS "targetId", a.target_name AS "targetName", a.details, a.created_at AS "createdAt",
         u.username AS "staff", u.role AS "staffRole"
       FROM staff_actions a LEFT JOIN users u ON u.id = a.staff_id ORDER BY a.created_at DESC, a.id DESC LIMIT $1 OFFSET $2`, [limit, skip]),
    db.query('SELECT count(*)::int AS n FROM staff_actions'),
  ]);
  return { actions: page.rows, total: total.rows[0].n };
};
