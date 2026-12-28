const { db, tx } = require('../config/postgres');
const StaffAction = require('./staffAction.Model');
const Notification = require('./notification.Model');
const refuse = require('../utils/refuse');
const { STAFF } = require('../utils/access');

const FIELDS = `a.id AS "_id", a.user_id AS "user", a.bio, a.social_links AS "socialLinks", a.portfolio_links AS "portfolioLinks", a.status,
  a.reviewed_by AS "reviewedBy", a.review_notes AS "reviewNotes", a.created_at AS "createdAt", a.updated_at AS "updatedAt"`;
const PERSON = `json_build_object('_id', u.id, 'name', u.name, 'username', u.username, 'email', u.email, 'profileImg', u.profile_img) AS "user"`;

/** A link the staff can safely click: http or https only. "instagram.com/me" gets its https. */
const linkOf = (text) => {
  const link = text.trim();
  if (!link) return '';
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(link) ? link : `https://${link}`);
    if (['http:', 'https:'].includes(url.protocol) && url.hostname.includes('.') && link.length <= 300) return url.href;
  } catch { /* not a link */ }
  throw refuse(400, 'Links must look like https://example.com/your-name');
};
const keep = (names, links) => Object.fromEntries(names.filter((n) => typeof links?.[n] === 'string').map((n) => [n, linkOf(links[n])]));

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

/**
 * The answer, the artist role, the record and the message to the person are saved together, or not at all.
 * Each application is answered once, never by the person who sent it, and approving never takes a staff role away.
 */
exports.review = (id, staff, { status, notes, notification }) => tx(async (client) => {
  const { rows: [found] } = await client.query(
    `SELECT a.id AS "_id", a.status, u.id AS "userId", u.username AS name, u.role FROM artist_applications a JOIN users u ON u.id = a.user_id WHERE a.id = $1 FOR UPDATE`, [String(id)]);
  if (!found) return null;
  if (found.userId === staff._id) throw refuse(403, 'Somebody else has to answer your own application.');
  if (found.status !== 'pending') throw refuse(409, `This application was already ${found.status}.`);
  if (status === 'approved' && STAFF.includes(found.role)) throw refuse(409, `This person is now ${found.role === 'admin' ? 'an admin' : 'a moderator'}. Approving would take that role away.`);

  const { rows } = await client.query(
    `UPDATE artist_applications a SET status = $2, reviewed_by = $3, review_notes = $4, updated_at = now() FROM users u WHERE a.id = $1 AND u.id = a.user_id RETURNING ${FIELDS}, ${PERSON}`,
    [found._id, status, staff._id, notes]);
  if (status === 'approved') await client.query("UPDATE users SET role = 'artist', updated_at = now() WHERE id = $1", [found.userId]);
  await StaffAction.record(client, staff, status === 'approved' ? 'approve_application' : 'reject_application', { type: 'application', ...found }, notes ? { reason: notes } : {});
  await Notification.send(client, found.userId, notification);
  return rows[0];
});
