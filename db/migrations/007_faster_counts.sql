-- Counting the songs of a genre or artist read every public song. These indexes hold all that the count needs, in the same order.
CREATE INDEX songs_public_ids ON songs (id) INCLUDE (uploaded_by) WHERE status = 'approved' AND NOT is_private;
CREATE INDEX song_genres_by_name_song ON song_genres (name, song_id);
CREATE INDEX song_artists_by_name_song ON song_artists (name, song_id);
DROP INDEX song_genres_by_name, song_artists_by_name;

-- Only public songs are ever searched, so the others need no place in the index
DROP INDEX songs_search;
CREATE INDEX songs_search ON songs USING gin (search) WHERE status = 'approved' AND NOT is_private;

ANALYZE songs, song_genres, song_artists;
