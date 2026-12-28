const { db, tx } = require('../config/postgres');
const { SONG, OWNER, CLOSED, setters } = require('./fields');
const StaffAction = require('./staffAction.Model');
const Notification = require('./notification.Model');
const refuse = require('../utils/refuse');
const { mayManage } = require('../utils/access');

const COLUMNS = { title: 'title', singer: 'singer', genre: 'genre', isPrivate: 'is_private', coverImageUrl: 'cover_image_url', status: 'status' };
const FULL = `${SONG}, s.total_listen_seconds AS "totalListenSeconds"`;
const PUBLIC = `s.status = 'approved' AND NOT s.is_private AND s.uploaded_by NOT IN ${CLOSED}`;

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

/** The words of a search, without signs. Ten are plenty. */
const wordsOf = (text) => [...new Set(String(text).slice(0, 200).match(/[\p{L}\p{M}\p{N}]+/gu))].slice(0, 10);

/** Songs with any of the words, those with all of them first. Sorting every match would be slow, so the two are read apart. */
const matching = async (where, filters, words, { limit, skip }) => {
  const n = filters.length + 1;
  const values = [...filters, words];
  const any = `${where} AND s.search @@ song_query($${n}::text[], false)`;
  const all = `${where} AND s.search @@ song_query($${n}::text[], true)`;
  if (words.length < 2) return paged(any, values, { fields: SONG, limit, skip });

  const [best, total] = await Promise.all([list(all, values, { fields: SONG, limit, skip }), count(any, values)]);
  if (best.length === limit) return { songs: best, total };
  const before = best.length || !skip ? skip + best.length : await count(all, values);
  const rest = await list(`${any} AND NOT s.search @@ song_query($${n}::text[], true)`, values, { fields: SONG, limit: limit - best.length, skip: Math.max(0, skip - before) });
  return { songs: [...best, ...rest], total };
};

/** Songs anyone may hear. "all" and nothing both mean no filter. */
exports.public = ({ text, genre, category, artist }, page) => {
  const pick = (value) => (value && value !== 'all' ? String(value).toLowerCase() : null);
  const where = `${PUBLIC} AND ($1::text IS NULL OR s.genre = (SELECT name FROM genres WHERE genre_key(name) = genre_key($1))) AND ($2::text IS NULL OR lower(s.category) = $2) AND ($3::text IS NULL OR lower(s.singer) = $3)`;
  const filters = [pick(genre), pick(category), pick(artist)];
  return text ? matching(where, filters, wordsOf(text), page) : paged(where, filters, { fields: SONG, ...page });
};

exports.byOwner = (userId, page) => paged('s.uploaded_by = $1', [userId], page);
exports.publicByOwner = (userId) => list(`s.uploaded_by = $1 AND ${PUBLIC}`, [userId]);
exports.all = () => list('true', [], { owner: 'staff', order: 's.created_at, s.id' });
/** Songs this person may review: a moderator gets none of an admin or another moderator. */
exports.pendingFor = (viewer) => list(
  `s.status = 'pending' AND ($1 = 'admin' OR s.uploaded_by = $2 OR NOT EXISTS (SELECT 1 FROM users a WHERE a.id = s.uploaded_by AND a.role IN ('admin', 'moderator')))`,
  [viewer.role, viewer._id], { owner: 'review' });

/** The song and its owner, held until the transaction ends. Null when there is none. */
const lockFor = async (client, id, staff) => {
  const { rows } = await client.query(
    `SELECT s.id AS "_id", s.title AS name, s.status, u.id AS "ownerId", u.role FROM songs s JOIN users u ON u.id = s.uploaded_by WHERE s.id = $1 FOR UPDATE OF s`, [String(id)]);
  if (!rows.length) return null;
  if (!mayManage(staff, { _id: rows[0].ownerId, role: rows[0].role })) throw refuse(403, 'You cannot manage a song of the staff.');
  return { ...rows[0], type: 'song' };
};
const because = (reason) => (reason ? ` Reason: ${reason}` : '');

/** The answer, the record of it and the message to the artist are saved together. */
exports.review = async (id, staff, status, reason) => {
  const found = await tx(async (client) => {
    const song = await lockFor(client, id, staff);
    if (!song || song.status === status) return song;
    await client.query('UPDATE songs SET status = $2 WHERE id = $1', [song._id, status]);
    await StaffAction.record(client, staff, { approved: 'approve_song', rejected: 'reject_song', pending: 'reopen_song' }[status], song, reason ? { reason } : {});
    if (status !== 'pending' && song.ownerId !== staff._id) {
      await Notification.send(client, song.ownerId, status === 'approved'
        ? { title: 'Song approved', message: `"${song.name}" is approved.`, type: 'success' }
        : { title: 'Song not approved', message: `"${song.name}" was not approved.${because(reason)}`, type: 'warning' });
    }
    return song;
  });
  return found && exports.byId(id);
};

exports.removeByStaff = (id, staff, reason) => tx(async (client) => {
  const song = await lockFor(client, id, staff);
  if (!song) return false;
  await client.query('DELETE FROM songs WHERE id = $1', [song._id]);
  await StaffAction.record(client, staff, 'delete_song', song, reason ? { reason } : {});
  if (song.ownerId !== staff._id) await Notification.send(client, song.ownerId, { title: 'Song removed', message: `"${song.name}" was removed by the StreamFlow team.${because(reason)}`, type: 'warning' });
  return true;
});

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
