const { db, tx } = require('../config/postgres');
const { SONG, withText, OWNER, CLOSED, setters, contains } = require('./fields');
const { isId } = require('../utils/ids');

/**
 * Albums and playlists are both a named, ordered list of songs with an owner.
 * The songs live in a table between the two, so a song is never copied and can never be listed twice.
 */
module.exports = function songList({ table, songs, key, extraFields = '', extraColumns = {} }) {
  const COLUMNS = { name: 'name', description: 'description', cover: 'cover', isPublic: 'is_public', status: 'status', ...extraColumns };
  const FIELDS = `l.id AS "_id", l.name, l.cover, l.description, l.is_public AS "isPublic", l.status, l.created_at AS "createdAt", l.updated_at AS "updatedAt", l.owner_id IN ${CLOSED} AS "isHidden"${extraFields}`;
  const FIRST_COVER = `(SELECT s.cover_image_url FROM ${songs} ls JOIN songs s ON s.id = ls.song_id WHERE ls.${key} = $1 ORDER BY ls.position LIMIT 1)`;
  const PUBLIC = `l.is_public AND l.status = 'approved' AND l.owner_id NOT IN ${CLOSED}`;

  /** Puts the songs of all these lists in place with one query. `full` false gives only their ids. */
  const withSongs = async (lists, full = true, client = db) => {
    if (!lists.length) return lists;
    const { rows } = await client.query(
      `SELECT ls.${key} AS "listId", ${full ? `${SONG}, s.total_listen_seconds AS "totalListenSeconds", s.uploaded_by AS "uploadedBy"` : 's.id AS "_id"'}
       FROM ${songs} ls JOIN songs s ON s.id = ls.song_id WHERE ls.${key} = ANY($1) ORDER BY ls.position`,
      [lists.map((l) => l._id)],
    );
    const byList = new Map(lists.map((l) => [l._id, []]));
    for (const { listId, ...song } of rows) byList.get(listId).push(full ? withText(song) : song._id);
    return lists.map((l) => ({ ...l, audio: byList.get(l._id) }));
  };

  /** `counted` adds to each list how many there are without the limit. */
  const find = async (where, values, { owner, full = true, limit = null, skip = 0, counted = false } = {}) => {
    const n = values.length;
    const { rows } = await db.query(
      `SELECT ${FIELDS}, ${owner ? OWNER[owner] : 'l.owner_id'} AS owner${counted ? ', l.total' : ''}
       FROM (SELECT *${counted ? ', count(*) OVER ()::int AS total' : ''} FROM ${table} l WHERE ${where} ORDER BY l.created_at DESC, l.id DESC LIMIT $${n + 1} OFFSET $${n + 2}) l JOIN users u ON u.id = l.owner_id
       ORDER BY l.created_at DESC, l.id DESC`,
      [...values, limit, skip],
    );
    return withSongs(rows, full);
  };
  const count = async (where, values) => (await db.query(`SELECT count(*)::int AS n FROM ${table} l WHERE ${where}`, values)).rows[0].n;
  const paged = async (where, values, options) => {
    const [items, total] = await Promise.all([find(where, values, options), count(where, values)]);
    return { items, total };
  };

  /** Replaces the songs, in this order. Ids that are not a song, or come twice, are left out. */
  const setSongs = async (client, id, ids) => {
    await client.query(`DELETE FROM ${songs} WHERE ${key} = $1`, [id]);
    await client.query(
      `INSERT INTO ${songs} (${key}, song_id, position)
       SELECT $1, s.id, min(wanted.place) FROM unnest($2::text[]) WITH ORDINALITY AS wanted(id, place) JOIN songs s ON s.id = wanted.id GROUP BY s.id`,
      [id, ids.filter(isId)],
    );
  };

  const update = async (client, id, fields, ids) => {
    const { sql, values } = setters(COLUMNS, fields, 2);
    await client.query(`UPDATE ${table} SET ${[...sql, 'updated_at = now()'].join(', ')} WHERE id = $1`, [id, ...values]);
    if (ids) await setSongs(client, id, ids);
  };

  /** Without a cover of its own, a list shows the one of its first song. */
  const create = async (client, ownerId, fields, ids = []) => {
    const { rows } = await client.query(`INSERT INTO ${table} (name, owner_id) VALUES ($1, $2) RETURNING id`, [fields.name, ownerId]);
    await update(client, rows[0].id, fields, ids);
    await client.query(`UPDATE ${table} SET cover = ${FIRST_COVER} WHERE id = $1 AND cover = 'No Cover' AND ${FIRST_COVER} IS NOT NULL`, [rows[0].id]);
    const { rows: made } = await client.query(`SELECT ${FIELDS}, l.owner_id AS owner FROM ${table} l WHERE l.id = $1`, [rows[0].id]);
    return (await withSongs(made, false, client))[0];
  };

  /** Adds a song at the end. The first song also gives the list its cover. False when it is already there. */
  const addSong = async (client, id, song) => {
    await client.query(`SELECT 1 FROM ${table} WHERE id = $1 FOR UPDATE`, [id]); // two songs added together get two places
    const { rows } = await client.query(
      `INSERT INTO ${songs} (${key}, song_id, position) SELECT $1, $2, COALESCE(max(position), 0) + 1 FROM ${songs} WHERE ${key} = $1
       ON CONFLICT DO NOTHING RETURNING position`, [id, song._id]);
    if (!rows.length) return false;
    await client.query(`UPDATE ${table} SET updated_at = now(), cover = CASE WHEN $3 AND cover = 'No Cover' THEN $2 ELSE cover END WHERE id = $1`, [id, song.coverImageUrl, rows[0].position === 1]);
    return true;
  };

  /** Removes a song. If the list showed that song's cover, it now shows the one of its first song. A cover of its own stays. */
  const removeSong = async (client, id, songId) => {
    const { rows } = await client.query(
      `DELETE FROM ${songs} ls USING songs s WHERE s.id = ls.song_id AND ls.${key} = $1 AND ls.song_id = $2 RETURNING s.cover_image_url AS cover`, [id, songId]);
    if (!rows.length) return;
    await client.query(
      `UPDATE ${table} SET updated_at = now(), cover = CASE WHEN cover IN ('No Cover', $2) THEN COALESCE(${FIRST_COVER}, 'No Cover') ELSE cover END WHERE id = $1`, [id, rows[0].cover]);
  };

  return {
    find,
    withSongs,
    createWith: create,
    updateWith: update,
    addSongWith: addSong,
    removeSongWith: removeSong,
    byId: async (id, options) => (await find('l.id = $1', [String(id)], options))[0] || null,
    byOwner: (userId, options) => paged('l.owner_id = $1', [userId], options),
    public: (page) => paged(PUBLIC, [], { owner: 'public', ...page }),
    publicByOwner: (userId) => find(`l.owner_id = $1 AND ${PUBLIC}`, [userId], { owner: 'public' }),
    /** What this person may review: a moderator gets nothing of an admin or another moderator. */
    pendingFor: (viewer, page) => paged(
      `l.status = 'pending' AND ($1 = 'admin' OR l.owner_id = $2 OR NOT EXISTS (SELECT 1 FROM users a WHERE a.id = l.owner_id AND a.role IN ('admin', 'moderator')))`,
      [viewer.role, viewer._id], { owner: 'staff', ...page }),
    /** Every name has to be read to find the matches, so they are counted on the way. Past the last page there is no row to tell the total. */
    search: async (text, page) => {
      const [where, values] = [`${PUBLIC} AND l.name ILIKE $1`, [contains(text)]];
      const found = await find(where, values, { owner: 'public', full: false, counted: true, ...page });
      return { items: found.map(({ total, ...item }) => item), total: found[0]?.total ?? (page.skip ? await count(where, values) : 0) };
    },
    update: (id, fields, ids) => tx((client) => update(client, id, fields, ids)),
    remove: async (id) => (await db.query(`DELETE FROM ${table} WHERE id = $1`, [String(id)])).rowCount > 0,

    create: (ownerId, fields, ids) => tx((client) => create(client, ownerId, fields, ids)),

    addSong: (id, song) => tx((client) => addSong(client, id, song)),
    removeSong: (id, songId) => tx((client) => removeSong(client, id, songId)),
  };
};
