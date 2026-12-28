const { db } = require('../config/postgres');
const { isId } = require('../utils/ids');

const playlists = require('./songList')({
  table: 'playlists',
  songs: 'playlist_songs',
  key: 'playlist_id',
  extraFields: ', l.is_album AS "isAlbum", COALESCE(l.source_album_id, l.source_playlist_id) AS "originalId"',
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

module.exports = { ...playlists, sourceOf };
