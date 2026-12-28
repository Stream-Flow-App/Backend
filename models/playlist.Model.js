const { db, tx } = require('../config/postgres');
const { isId } = require('../utils/ids');

const playlists = require('./songList')({
  table: 'playlists',
  songs: 'playlist_songs',
  key: 'playlist_id',
  extraFields: ', l.is_album AS "isAlbum", COALESCE(l.source_album_id, l.source_playlist_id) AS "originalId", l.source_album_id IS NOT NULL AS "isSavedAlbum"',
  extraColumns: { isAlbum: 'is_album', sourceAlbum: 'source_album_id', sourcePlaylist: 'source_playlist_id' },
});

/** The website sends one id for "copied from", which can be an album or a playlist. */
const sourceOf = async (id) => {
  if (!isId(id)) return {};
  const { rows } = await db.query(
    'SELECT (SELECT id FROM albums WHERE id = $1) AS album, (SELECT id FROM playlists WHERE id = $1) AS playlist', [id]);
  const { album, playlist } = rows[0];
  return album ? { sourceAlbum: album } : playlist ? { sourcePlaylist: playlist } : {};
};

/** Saves a copy of an album or a playlist to somebody's library. Whoever has one already gets that one, also when two devices ask at once. */
const saveCopy = (ownerId, fields, ids) => tx(async (client) => {
  await client.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [ownerId]); // one copy at a time per person
  const { rows } = await client.query(
    'SELECT id FROM playlists WHERE owner_id = $1 AND (source_album_id = $2 OR source_playlist_id = $3) ORDER BY created_at LIMIT 1',
    [ownerId, fields.sourceAlbum ?? null, fields.sourcePlaylist ?? null]);
  return rows.length ? { id: rows[0].id, isNew: false } : { id: (await playlists.createWith(client, ownerId, fields, ids))._id, isNew: true };
});

module.exports = { ...playlists, sourceOf, saveCopy };
