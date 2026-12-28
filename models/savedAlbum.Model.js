const { db } = require('../config/postgres');
const { OWNER, CLOSED } = require('./fields');
const Album = require('./album.Model');

/**
 * Saved albums in the shape of a playlist, which is how the library shows them. Name, cover and songs always come from the album.
 * While the album is private or rejected, the link stays but shows nothing of it, unless the person may open the album anyway.
 */
const ROWS = `
  SELECT v.id, v.user_id, v.album_id, v.created_at, v.available, v.updated_at,
    CASE WHEN v.available THEN v.name ELSE 'Unavailable album' END AS name,
    CASE WHEN v.available THEN v.cover ELSE 'No Cover' END AS cover,
    CASE WHEN v.available THEN v.description ELSE 'No Description' END AS description
  FROM (SELECT sa.*, a.name, a.description, ${Album.COVER} AS cover, a.updated_at,
          (a.is_public AND a.status = 'approved' AND a.owner_id NOT IN ${CLOSED}) OR a.owner_id = me.id OR me.role IN ('admin', 'moderator') AS available
        FROM saved_albums sa JOIN albums a ON a.id = sa.album_id JOIN users me ON me.id = sa.user_id) v`;
exports.ROWS = ROWS;

/** Saves an album. Whoever has it already gets the same link, also when two devices ask at once. */
exports.save = async (userId, albumId) => {
  const { rows } = await db.query('INSERT INTO saved_albums (user_id, album_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id', [userId, albumId]);
  if (rows.length) return { id: rows[0].id, isNew: true };
  return { id: (await db.query('SELECT id FROM saved_albums WHERE user_id = $1 AND album_id = $2', [userId, albumId])).rows[0].id, isNew: false };
};

exports.byId = async (id, { owner, full = true } = {}) => {
  const { rows } = await db.query(
    `SELECT v.id AS "_id", v.name, v.cover, v.description, false AS "isPublic", 'approved' AS status, v.created_at AS "createdAt", v.updated_at AS "updatedAt",
       v.album_id AS "originalId", true AS "isSavedAlbum", v.available AS "isAvailable", ${owner ? OWNER[owner] : 'v.user_id'} AS owner
     FROM (${ROWS} WHERE v.id = $1) v JOIN users u ON u.id = v.user_id`, [id]);
  if (!rows.length) return null;
  const [{ audio }] = rows[0].isAvailable ? await Album.withSongs([{ _id: rows[0].originalId }], full) : [{ audio: [] }];
  return { ...rows[0], audio };
};

exports.remove = async (id) => (await db.query('DELETE FROM saved_albums WHERE id = $1', [id])).rowCount > 0;
