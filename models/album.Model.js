const { tx } = require('../config/postgres');
const Playlist = require('./playlist.Model');
const albums = require('./songList')({ table: 'albums', songs: 'album_songs', key: 'album_id' });

/** Saves an album, and every playlist that is a saved copy of it, together. */
const updateWithCopies = (id, fields, ids) => tx(async (client) => {
  await albums.updateWith(client, id, fields, ids);
  await client.query(
    `UPDATE playlists p SET name = a.name, description = a.description, cover = a.cover, updated_at = now() FROM albums a WHERE a.id = $1 AND p.source_album_id = a.id`, [id]);
  const { rows: copies } = await client.query('SELECT id FROM playlists WHERE source_album_id = $1', [id]);
  const { rows: songs } = await client.query('SELECT song_id FROM album_songs WHERE album_id = $1 ORDER BY position', [id]);
  for (const copy of copies) await Playlist.setSongs(client, copy.id, songs.map((s) => s.song_id));
});

module.exports = { ...albums, updateWithCopies };
