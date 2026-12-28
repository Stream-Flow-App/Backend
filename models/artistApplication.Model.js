const { db, tx } = require('../config/postgres');

const FIELDS = `a.id AS "_id", a.user_id AS "user", a.bio, a.social_links AS "socialLinks", a.portfolio_links AS "portfolioLinks", a.status,
  a.reviewed_by AS "reviewedBy", a.review_notes AS "reviewNotes", a.created_at AS "createdAt", a.updated_at AS "updatedAt"`;
const PERSON = `json_build_object('_id', u.id, 'name', u.name, 'username', u.username, 'email', u.email, 'profileImg', u.profile_img) AS "user"`;

const keep = (names, links) => Object.fromEntries(names.filter((n) => typeof links?.[n] === 'string').map((n) => [n, links[n].trim()]));

exports.byUser = async (userId) => (await db.query(`SELECT ${FIELDS} FROM artist_applications a WHERE a.user_id = $1`, [userId])).rows[0] || null;

/** Sends an application, or sends a rejected one again. */
exports.submit = async (userId, { bio, socialLinks, portfolioLinks }) => (await db.query(
  `INSERT INTO artist_applications AS a (user_id, bio, social_links, portfolio_links) VALUES ($1, $2, $3, $4)
   ON CONFLICT (user_id) DO UPDATE SET bio = EXCLUDED.bio, social_links = EXCLUDED.social_links, portfolio_links = EXCLUDED.portfolio_links,
     status = 'pending', review_notes = NULL, updated_at = now()
   RETURNING ${FIELDS}`,
  [userId, bio, keep(['instagram', 'twitter'], socialLinks), keep(['soundcloud', 'youtube', 'spotify'], portfolioLinks)])).rows[0];

exports.pending = async () => (await db.query(
  `SELECT ${FIELDS}, ${PERSON} FROM artist_applications a JOIN users u ON u.id = a.user_id WHERE a.status = 'pending' ORDER BY a.created_at DESC`)).rows;

/** The answer, the artist role and the message to the person are saved together, or not at all. */
exports.review = (id, reviewerId, { status, notes, notification }) => tx(async (client) => {
  const { rows } = await client.query(
    `UPDATE artist_applications a SET status = $2, reviewed_by = $3, review_notes = $4, updated_at = now() FROM users u WHERE a.id = $1 AND u.id = a.user_id RETURNING ${FIELDS}, ${PERSON}`,
    [String(id), status, reviewerId, notes]);
  if (!rows.length) return null;
  const userId = rows[0].user._id;
  if (status === 'approved') await client.query("UPDATE users SET role = 'artist', updated_at = now() WHERE id = $1", [userId]);
  await client.query('INSERT INTO notifications (user_id, title, message, type) VALUES ($1, $2, $3, $4)', [userId, notification.title, notification.message, notification.type]);
  return rows[0];
});
