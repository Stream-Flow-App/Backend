const { db } = require('../config/postgres');
const { SONG, OWNER, setters } = require('./fields');

const COLUMNS = { title: 'title', singer: 'singer', genre: 'genre', isPrivate: 'is_private', coverImageUrl: 'cover_image_url', status: 'status' };
const FULL = `${SONG}, s.total_listen_seconds AS "totalListenSeconds"`;
const PUBLIC = "s.status = 'approved' AND NOT s.is_private";

const list = async (where, values, { owner = 'public', fields = FULL, limit = null, skip = 0, order = 's.created_at DESC, s.id DESC' } = {}) => {
  const n = values.length;
  // The page is picked first, so the owners of skipped songs are never looked up
  const { rows } = await db.query(
    `SELECT ${fields}, ${OWNER[owner]} AS "uploadedBy"
     FROM (SELECT * FROM songs s WHERE ${where} ORDER BY ${order} LIMIT $${n + 1} OFFSET $${n + 2}) s JOIN users u ON u.id = s.uploaded_by
     ORDER BY ${order}`,
    [...values, limit, skip],
  );
  return rows;
};
const count = async (where, values) => (await db.query(`SELECT count(*)::int AS n FROM songs s WHERE ${where}`, values)).rows[0].n;
const paged = async (where, values, options) => {
  const [songs, total] = await Promise.all([list(where, values, options), count(where, values)]);
  return { songs, total };
};

exports.byId = async (id) => (await db.query(`SELECT ${FULL}, s.uploaded_by AS "uploadedBy" FROM songs s WHERE s.id = $1`, [String(id)])).rows[0] || null;

/** Several songs in the order they were asked for, for the player's queue. */
exports.byIds = async (ids) => {
  const { rows } = await db.query(`SELECT ${SONG}, s.uploaded_by AS "uploadedBy" FROM unnest($1::text[]) WITH ORDINALITY AS wanted(id, place) JOIN songs s ON s.id = wanted.id ORDER BY place`, [ids]);
  return rows;
};

/** The genre as it is already written, so another spelling does not become another genre. A new one is added. */
const genreOf = async (name) => (await db.query(
  'INSERT INTO genres (name) VALUES ($1) ON CONFLICT (genre_key(name)) DO UPDATE SET name = genres.name RETURNING name', [String(name).trim()])).rows[0].name;
const tidy = (text) => String(text).trim().replace(/\s+/g, ' ');

exports.create = async (song) => {
  const { rows } = await db.query(
    `INSERT INTO songs AS s (title, singer, genre, duration, audio_url, cover_image_url, is_private, status, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${FULL}, s.uploaded_by AS "uploadedBy"`,
    [song.title, tidy(song.singer), await genreOf(song.genre), song.duration, song.audioUrl, song.coverImageUrl, song.isPrivate, song.status, song.uploadedBy],
  );
  return rows[0];
};

exports.update = async (id, fields) => {
  const clean = { ...fields };
  if (clean.genre !== undefined) clean.genre = await genreOf(clean.genre);
  if (clean.singer !== undefined) clean.singer = tidy(clean.singer);
  const { sql, values } = setters(COLUMNS, clean, 2);
  if (!sql.length) return exports.byId(id);
  const { rows } = await db.query(`UPDATE songs s SET ${sql.join(', ')} WHERE s.id = $1 RETURNING ${FULL}, s.uploaded_by AS "uploadedBy"`, [String(id), ...values]);
  return rows[0] || null;
};

/** Also takes the song out of every album, playlist and favourites list. */
exports.remove = async (id) => (await db.query('DELETE FROM songs WHERE id = $1', [String(id)])).rowCount > 0;

exports.addListening = async (id, seconds, plays) => {
  const { rows } = await db.query(
    `UPDATE songs SET total_listen_seconds = total_listen_seconds + $2, listen_times = listen_times + $3 WHERE id = $1
     RETURNING listen_times AS "listenTimes", total_listen_seconds AS "totalListenSeconds"`,
    [String(id), seconds, plays],
  );
  return rows[0] || null;
};

/** Songs anyone may hear. "all" and nothing both mean no filter. */
exports.public = ({ text, genre, category, artist }, { limit, skip }) => {
  const pick = (value) => (value && value !== 'all' ? String(value).toLowerCase() : null);
  // Any of the words may match, as before. An empty query, such as only "the", finds nothing.
  const where = `${PUBLIC} AND ($1::text IS NULL OR s.genre = (SELECT name FROM genres WHERE genre_key(name) = genre_key($1))) AND ($2::text IS NULL OR lower(s.category) = $2) AND ($3::text IS NULL OR lower(s.singer) = $3)
    ${text ? "AND s.search @@ replace(plainto_tsquery('english', plain($4))::text, '&', '|')::tsquery" : ''}`;
  return paged(where, [pick(genre), pick(category), pick(artist), ...(text ? [String(text).slice(0, 200)] : [])], { fields: SONG, limit, skip });
};

exports.byOwner = (userId, page) => paged('s.uploaded_by = $1', [userId], page);
exports.publicByOwner = (userId) => list(`s.uploaded_by = $1 AND ${PUBLIC}`, [userId]);
exports.all = () => list('true', [], { owner: 'staff', order: 's.created_at, s.id' });
exports.pending = (page) => paged("s.status = 'pending'", [], { ...page, owner: 'staff' });
/** Moderators do not review what an admin uploaded. */
exports.pendingFor = (role) => list(`s.status = 'pending' AND ($1 <> 'moderator' OR NOT EXISTS (SELECT 1 FROM users a WHERE a.id = s.uploaded_by AND a.role = 'admin'))`, [role], { owner: 'review' });

/** Adds or removes a favourite. Null when there is no such song. */
exports.toggleFavorite = async (userId, songId) => {
  const removed = await db.query('DELETE FROM favorites WHERE user_id = $1 AND song_id = $2', [userId, songId]);
  if (removed.rowCount) return false;
  const added = await db.query('INSERT INTO favorites (user_id, song_id) SELECT $1, id FROM songs WHERE id = $2 ON CONFLICT DO NOTHING', [userId, songId]);
  return added.rowCount || await exports.byId(songId) ? true : null;
};

exports.favorites = async (userId) => (await db.query(
  `SELECT ${FULL}, ${OWNER.public} AS "uploadedBy" FROM favorites f JOIN songs s ON s.id = f.song_id JOIN users u ON u.id = s.uploaded_by
   WHERE f.user_id = $1 AND ${PUBLIC} ORDER BY f.created_at`, [userId])).rows;
