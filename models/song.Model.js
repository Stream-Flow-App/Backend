const { db, tx } = require('../config/postgres');
const { SONG, withText, OWNER, CLOSED, setters } = require('./fields');
const StaffAction = require('./staffAction.Model');
const Notification = require('./notification.Model');
const names = require('./songNames');
const refuse = require('../utils/refuse');
const { mayManage } = require('../utils/access');
const { remember, forget } = require('../utils/query');

const COLUMNS = { title: 'title', isPrivate: 'is_private', coverImageUrl: 'cover_image_url', status: 'status' };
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
  return rows.map(withText);
};
const count = async (where, values) => (await db.query(`SELECT count(*)::int AS n FROM songs s WHERE ${where}`, values)).rows[0].n;
/** Counting is the slow half of a page, and the next pages need the same number, so it is kept for 30 seconds or until songs change. */
const keptCount = (where, values) => remember(`count ${JSON.stringify([where, values])}`, () => count(where, values));
/** For after a change in which songs are public. */
exports.countAgain = () => forget('count ');
const thenCountAgain = (change) => async (...args) => {
  const result = await change(...args);
  exports.countAgain();
  return result;
};
const paged = async (where, values, options, counted = count) => {
  const [songs, total] = await Promise.all([list(where, values, options), counted(where, values)]);
  return { songs, total };
};

exports.byId = async (id, client = db) => (await client.query(`SELECT ${FULL}, s.uploaded_by AS "uploadedBy" FROM songs s WHERE s.id = $1`, [String(id)])).rows.map(withText)[0] || null;

/** Several songs in the order they were asked for, for the player's queue. */
exports.byIds = async (ids) => {
  const { rows } = await db.query(`SELECT ${SONG}, s.uploaded_by AS "uploadedBy" FROM unnest($1::text[]) WITH ORDINALITY AS wanted(id, place) JOIN songs s ON s.id = wanted.id ORDER BY place`, [ids]);
  return rows.map(withText);
};

/** A song this person already has: the same title, artists and length. A refused one may be tried again. */
const isRepeat = async (client, { title, duration, uploadedBy }, artists) => (await client.query(
  `SELECT 1 FROM songs s WHERE s.uploaded_by = $1 AND name_key(s.title) = name_key($2) AND abs(s.duration - $3) < 2000 AND s.status <> 'rejected'
   AND ARRAY(SELECT name_key(name) FROM song_artists WHERE song_id = s.id ORDER BY 1) = ARRAY(SELECT DISTINCT name_key(n) FROM unnest($4::text[]) n ORDER BY 1)`,
  [uploadedBy, title, duration, artists])).rowCount > 0;
const REPEATED = 'You already uploaded this song.';

/** Checked before the files are sent to the cloud, so a repeat costs nothing. create() checks again. */
exports.refuseRepeat = async (song) => {
  const artists = await names.read('artists', song.singer);
  await names.read('genres', song.genre);
  if (await isRepeat(db, song, artists)) throw refuse(409, REPEATED);
};

exports.create = thenCountAgain((song) => tx(async (client) => {
  const [artists, genres] = [await names.read('artists', song.singer, client), await names.read('genres', song.genre, client)];
  // One upload of a person at a time, so a double click cannot pass the check twice
  await client.query("SELECT pg_advisory_xact_lock(hashtext('upload:' || $1))", [song.uploadedBy]);
  if (await isRepeat(client, song, artists)) throw refuse(409, REPEATED);
  const { rows } = await client.query(
    `INSERT INTO songs (title, duration, audio_url, cover_image_url, is_private, status, uploaded_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [song.title, song.duration, song.audioUrl, song.coverImageUrl, song.isPrivate, song.status, song.uploadedBy],
  );
  await names.link(client, rows[0].id, 'artists', artists);
  await names.link(client, rows[0].id, 'genres', genres);
  return exports.byId(rows[0].id, client);
}));

exports.update = thenCountAgain((id, { singer, genre, ...fields }) => tx(async (client) => {
  const { sql, values } = setters(COLUMNS, fields, 2);
  // The row is locked even when only names change, so two edits cannot mix their names
  const { rowCount } = await client.query(sql.length ? `UPDATE songs SET ${sql.join(', ')} WHERE id = $1` : 'SELECT 1 FROM songs WHERE id = $1 FOR UPDATE', [String(id), ...values]);
  if (!rowCount) return null;
  if (singer !== undefined) await names.link(client, String(id), 'artists', await names.read('artists', singer, client));
  if (genre !== undefined) await names.link(client, String(id), 'genres', await names.read('genres', genre, client));
  return exports.byId(id, client);
}));

/** Also takes the song out of every album, playlist and favourites list. Gives the addresses of its files, or null when there is no such song. */
const remove = async (id, client = db) => (await client.query(
  'DELETE FROM songs WHERE id = $1 RETURNING audio_url AS "audioUrl", cover_image_url AS "coverImageUrl"', [String(id)])).rows[0] || null;
exports.remove = thenCountAgain((id) => remove(id));

exports.addListening = async (id, seconds, plays) => {
  const { rows } = await db.query(
    `UPDATE songs SET total_listen_seconds = total_listen_seconds + $2, listen_times = listen_times + $3 WHERE id = $1
     RETURNING listen_times AS "listenTimes", total_listen_seconds AS "totalListenSeconds"`,
    [String(id), seconds, plays],
  );
  return rows[0] || null;
};

/** The words of a search, without signs. Ten are plenty. Their order changes nothing, so they are sorted to share kept counts. */
const wordsOf = (text) => [...new Set(String(text).slice(0, 200).match(/[\p{L}\p{M}\p{N}]+/gu))].slice(0, 10).sort();

/** Songs with any of the words, those with all of them first. Sorting every match would be slow, so the two are read apart. */
const matching = async (where, filters, words, { limit, skip }) => {
  const n = filters.length + 1;
  const values = [...filters, words];
  const any = `${where} AND s.search @@ song_query($${n}::text[], false)`;
  const all = `${where} AND s.search @@ song_query($${n}::text[], true)`;
  if (words.length < 2) return paged(any, values, { fields: SONG, limit, skip }, keptCount);

  const [best, total] = await Promise.all([list(all, values, { fields: SONG, limit, skip }), keptCount(any, values)]);
  if (best.length === limit) return { songs: best, total };
  const before = best.length || !skip ? skip + best.length : await count(all, values); // decides which songs come next, so never an old number
  const rest = await list(`${any} AND NOT s.search @@ song_query($${n}::text[], true)`, values, { fields: SONG, limit: limit - best.length, skip: Math.max(0, skip - before) });
  return { songs: [...best, ...rest], total };
};

const linkedTo = (table) => (n) => `EXISTS (SELECT 1 FROM song_${table} l WHERE l.song_id = s.id AND l.name = (SELECT name FROM ${table} WHERE name_key(name) = name_key($${n})))`;
const FILTERS = { genre: linkedTo('genres'), artist: linkedTo('artists'), category: (n) => `s.category = lower($${n})` };

/** The public songs that pass the filters. "all" and nothing both mean no filter. */
const allowed = (asked) => {
  const used = Object.keys(FILTERS).filter((name) => asked[name] && asked[name] !== 'all');
  const values = used.map((name) => String(asked[name]));
  return { values, where: [PUBLIC, ...used.map((name, i) => FILTERS[name](i + 1))].join(' AND ') };
};

/** Songs anyone may hear. */
exports.public = ({ text, ...asked }, page) => {
  const { where, values } = allowed(asked);
  return text ? matching(where, values, wordsOf(text), page) : paged(where, values, { fields: SONG, ...page }, keptCount);
};

const MOST_NAMES = 200;
/**
 * The genres and artists to choose from, the most used first. Each list leaves out its own filter,
 * so another name can be chosen, and every name on it finds a song. An artist gets the picture of an uploader who has one,
 * their own account before anybody they made a song with.
 */
exports.publicNames = async (asked) => {
  const read = async (table, own, more = '') => {
    const { where, values } = allowed({ ...asked, [own]: 'all' });
    return (await db.query(
      `SELECT link.name${more} FROM songs s JOIN song_${table} link ON link.song_id = s.id JOIN users u ON u.id = s.uploaded_by
       WHERE ${where} GROUP BY link.name ORDER BY count(*) DESC, link.name LIMIT ${MOST_NAMES}`, values)).rows;
  };
  const [genres, artists] = await Promise.all([
    read('genres', 'genre'),
    read('artists', 'artist', `, (array_agg(u.profile_img ORDER BY name_key(u.name) = name_key(link.name) DESC, s.created_at DESC) FILTER (WHERE u.profile_img <> 'No Profile Picture'))[1] AS image`),
  ]);
  return { genres, artists };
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
exports.review = thenCountAgain(async (id, staff, status, reason) => {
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
});

exports.removeByStaff = thenCountAgain((id, staff, reason) => tx(async (client) => {
  const song = await lockFor(client, id, staff);
  if (!song) return null;
  const files = await remove(song._id, client);
  await StaffAction.record(client, staff, 'delete_song', song, reason ? { reason } : {});
  if (song.ownerId !== staff._id) await Notification.send(client, song.ownerId, { title: 'Song removed', message: `"${song.name}" was removed by the StreamFlow team.${because(reason)}`, type: 'warning' });
  return files;
}));

/** Adds or removes a favourite. Null when there is no such song. */
exports.toggleFavorite = async (userId, songId) => {
  const removed = await db.query('DELETE FROM favorites WHERE user_id = $1 AND song_id = $2', [userId, songId]);
  if (removed.rowCount) return false;
  const added = await db.query('INSERT INTO favorites (user_id, song_id) SELECT $1, id FROM songs WHERE id = $2 ON CONFLICT DO NOTHING', [userId, songId]);
  return added.rowCount || await exports.byId(songId) ? true : null;
};

exports.favorites = async (userId) => (await db.query(
  `SELECT ${FULL}, ${OWNER.public} AS "uploadedBy" FROM favorites f JOIN songs s ON s.id = f.song_id JOIN users u ON u.id = s.uploaded_by
   WHERE f.user_id = $1 AND ${PUBLIC} ORDER BY f.created_at`, [userId])).rows.map(withText);
