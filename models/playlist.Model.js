const { db, tx } = require('../config/postgres');
const { CLOSED } = require('./fields');
const SavedAlbum = require('./savedAlbum.Model');

const playlists = require('./songList')({
  table: 'playlists',
  songs: 'playlist_songs',
  key: 'playlist_id',
  extraFields: ', l.source_playlist_id AS "originalId", false AS "isSavedAlbum"',
  extraColumns: { sourcePlaylist: 'source_playlist_id' },
});

/** Saves a copy of a playlist, which its new owner may change. Whoever has one already gets that one, also when two devices ask at once. */
const saveCopy = (ownerId, fields, ids) => tx(async (client) => {
  await client.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [ownerId]); // one copy at a time per person
  const { rows } = await client.query('SELECT id FROM playlists WHERE owner_id = $1 AND source_playlist_id = $2 ORDER BY created_at LIMIT 1', [ownerId, fields.sourcePlaylist]);
  return rows.length ? { id: rows[0].id, isNew: false } : { id: (await playlists.createWith(client, ownerId, fields, ids))._id, isNew: true };
});

/**
 * Somebody's own playlists and saved albums, newest first. The songs are only ids, and only of songs this person may hear:
 * the library shows how many there are, and a playlist loads its songs when it is opened.
 */
const library = async (user, { limit, skip }) => {
  const [page, total] = await Promise.all([
    db.query(
      `SELECT l.id AS "_id", l.name, l.cover, l.description, l.is_public AS "isPublic", l.status, l.created_at AS "createdAt", l.updated_at AS "updatedAt",
         COALESCE(l.album_id, l.source_playlist_id) AS "originalId", l.album_id IS NOT NULL AS "isSavedAlbum", l.available AS "isAvailable", $1 AS owner,
         ARRAY(SELECT e.song_id
               FROM (SELECT song_id, position FROM playlist_songs WHERE playlist_id = l.id
                     UNION ALL SELECT song_id, position FROM album_songs WHERE album_id = l.album_id AND l.available) e JOIN songs s ON s.id = e.song_id
               WHERE (s.status = 'approved' AND NOT s.is_private AND s.uploaded_by NOT IN ${CLOSED}) OR s.uploaded_by = $1 OR $2 ORDER BY e.position) AS audio
       FROM (SELECT id, name, cover, description, is_public, status, created_at, updated_at, source_playlist_id, NULL AS album_id, true AS available FROM playlists WHERE owner_id = $1
             UNION ALL
             SELECT id, name, cover, description, false, 'approved', created_at, updated_at, NULL, album_id, available FROM (${SavedAlbum.ROWS} WHERE v.user_id = $1) saved
             ORDER BY created_at DESC, id DESC LIMIT $3 OFFSET $4) l
       ORDER BY l.created_at DESC, l.id DESC`,
      [user._id, ['admin', 'moderator'].includes(user.role), limit, skip]),
    db.query('SELECT ((SELECT count(*) FROM playlists WHERE owner_id = $1) + (SELECT count(*) FROM saved_albums WHERE user_id = $1))::int AS n', [user._id]),
  ]);
  return { items: page.rows, total: total.rows[0].n };
};

module.exports = {
  ...playlists,
  saveCopy,
  library,
  /** A playlist or a saved album. */
  byId: async (id, options) => await playlists.byId(id, options) || SavedAlbum.byId(String(id), options),
  remove: async (id) => await playlists.remove(id) || SavedAlbum.remove(String(id)),
};
