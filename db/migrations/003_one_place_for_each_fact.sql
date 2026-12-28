-- GENRES: one row per genre, so "Hip hop", "Hip Hop" and "Hip-Hop" cannot live side by side.
-- Songs point to the name itself: reading a song needs no join, and renaming a genre renames it on every song.
CREATE FUNCTION genre_key(name text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT lower(regexp_replace(name, '[\s-]+', '', 'g')) $$;

CREATE TABLE genres (name text PRIMARY KEY CHECK (name <> ''));
CREATE UNIQUE INDEX genres_key ON genres (genre_key(name));
ALTER TABLE genres ENABLE ROW LEVEL SECURITY;

-- The spelling used most wins, then one that starts with a capital
INSERT INTO genres
SELECT DISTINCT ON (genre_key(name)) name FROM (SELECT btrim(genre) AS name, count(*) AS uses FROM songs GROUP BY 1) g
ORDER BY genre_key(name), uses DESC, name ~ '^[A-Z]' DESC, name COLLATE "C" DESC;

UPDATE songs s SET genre = g.name, singer = btrim(regexp_replace(s.singer, '\s+', ' ', 'g'))
FROM genres g WHERE genre_key(g.name) = genre_key(s.genre);

ALTER TABLE songs ADD CONSTRAINT songs_genre_fkey FOREIGN KEY (genre) REFERENCES genres ON UPDATE CASCADE;
CREATE INDEX songs_by_genre ON songs (genre);

-- SAVED ALBUMS: a link to the album in place of a copy of its name, cover and songs.
CREATE TABLE saved_albums (
  id         text PRIMARY KEY DEFAULT new_id(),
  user_id    text NOT NULL REFERENCES users ON DELETE CASCADE,
  album_id   text NOT NULL REFERENCES albums ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, album_id)
);
CREATE INDEX saved_albums_by_album ON saved_albums (album_id);
ALTER TABLE saved_albums ENABLE ROW LEVEL SECURITY;

-- Copies of an album people can open become links with the same id. Copies of one they cannot open stay, as ordinary playlists.
INSERT INTO saved_albums (id, user_id, album_id, created_at)
SELECT p.id, p.owner_id, p.source_album_id, p.created_at FROM playlists p JOIN albums a ON a.id = p.source_album_id
WHERE a.is_public AND a.status = 'approved' ORDER BY p.created_at ON CONFLICT DO NOTHING;
DELETE FROM playlists p USING saved_albums s WHERE s.user_id = p.owner_id AND s.album_id = p.source_album_id;

-- Albums have had a table of their own for long, so nothing sets is_album any more.
ALTER TABLE playlists DROP COLUMN source_album_id, DROP COLUMN is_album;

-- ALBUM EDITS: an artist's edit of a public album waits here for review, and listeners keep the album as it is.
ALTER TABLE albums
  ADD COLUMN draft_of text UNIQUE REFERENCES albums ON DELETE CASCADE,
  ADD CHECK (draft_of IS NULL OR status <> 'approved');
COMMENT ON COLUMN albums.draft_of IS 'Set on an edit that waits for review. Approving it moves its content into that album and removes this row.';

-- PHONES: no number is no value, not a sentence.
ALTER TABLE users ALTER COLUMN phone DROP DEFAULT, ALTER COLUMN phone DROP NOT NULL;
UPDATE users SET phone = NULL WHERE phone IN ('No Phone Number', '');
