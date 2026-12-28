const { tx } = require('../config/postgres');
const Playlist = require('./playlist.Model');
const albums = require('./songList')({ table: 'albums', songs: 'album_songs', key: 'album_id' });

/**
 * Saves an album. Playlists that are a saved copy of it follow in the same step, but only when it is approved:
 * until an edit is reviewed, listeners keep the last version that was.
 */
const save = async (client, id, fields, ids) => {
  await albums.updateWith(client, id, fields, ids);
  const { rows: copies } = await client.query(
    `UPDATE playlists p SET name = a.name, description = a.description, updated_at = now(),
       cover = COALESCE(NULLIF(a.cover, 'No Cover'), (SELECT s.cover_image_url FROM album_songs ls JOIN songs s ON s.id = ls.song_id WHERE ls.album_id = a.id ORDER BY ls.position LIMIT 1), 'No Cover')
     FROM albums a WHERE a.id = $1 AND a.is_public AND a.status = 'approved' AND p.source_album_id = a.id RETURNING p.id`, [id]);
  if (!copies.length) return;
  const { rows: songs } = await client.query('SELECT song_id FROM album_songs WHERE album_id = $1 ORDER BY position', [id]);
  for (const copy of copies) await Playlist.setSongs(client, copy.id, songs.map((s) => s.song_id));
};

module.exports = {
  ...albums,
  update: (id, fields, ids) => tx((client) => save(client, id, fields, ids)),
  addSong: (id, song, fields) => albums.addSong(id, song, (client) => save(client, id, fields)),
  removeSong: (id, songId, fields) => albums.removeSong(id, songId, (client) => save(client, id, fields)),
};
