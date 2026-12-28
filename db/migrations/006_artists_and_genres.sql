-- ARTISTS AND GENRES: every name is written once, and songs link to it. A song can have several of each.
-- Links hold the name itself, so reading a song needs no join, and renaming it once renames it on every song.

-- Two spellings are the same name when only case, accents, spaces or hyphens differ. (An index needs the full name of plain.)
CREATE FUNCTION name_key(name text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT regexp_replace(public.plain(name), '[\s-]+', '', 'g') $$;

-- Mistakes and second spellings that no rule can find
ALTER TABLE songs DROP CONSTRAINT songs_genre_fkey;
UPDATE songs SET singer = fix.good FROM (VALUES
  ('huntrix', 'HUNTR/X'), ('huntrx', 'HUNTR/X'), ('healsey', 'Halsey'), ('jaysean', 'Jay Sean'), ('rumijinu', 'Rumi, Jinu')
) AS fix(bad, good) WHERE name_key(singer) = fix.bad;
UPDATE songs SET genre = fix.good FROM (VALUES
  ('alternative&indiegenre', 'Alternative, Indie'), ('kpop', 'K-Pop')
) AS fix(bad, good) WHERE name_key(genre) = fix.bad;

CREATE TABLE artists (name text PRIMARY KEY CHECK (name_key(name) <> ''));
CREATE UNIQUE INDEX artists_key ON artists (name_key(name));

CREATE TABLE song_artists (
  song_id  text NOT NULL REFERENCES songs ON DELETE CASCADE,
  name     text NOT NULL REFERENCES artists ON UPDATE CASCADE,
  position integer NOT NULL,
  PRIMARY KEY (song_id, name)
);
CREATE INDEX song_artists_by_name ON song_artists (name);

CREATE TABLE song_genres (
  song_id  text NOT NULL REFERENCES songs ON DELETE CASCADE,
  name     text NOT NULL REFERENCES genres ON UPDATE CASCADE,
  position integer NOT NULL,
  PRIMARY KEY (song_id, name)
);
CREATE INDEX song_genres_by_name ON song_genres (name);

ALTER TABLE artists ENABLE ROW LEVEL SECURITY;
ALTER TABLE song_artists ENABLE ROW LEVEL SECURITY;
ALTER TABLE song_genres ENABLE ROW LEVEL SECURITY;

-- The lists that were one text become links. The spelling used most wins, then one that starts with a capital.
CREATE TEMP TABLE parts ON COMMIT DROP AS
  SELECT s.id AS song_id, 'artist' AS kind, btrim(p.name) AS name, p.position FROM songs s, regexp_split_to_table(s.singer, '[,;]') WITH ORDINALITY p(name, position)
  UNION ALL
  SELECT s.id, 'genre', CASE WHEN p.name = lower(p.name) THEN initcap(btrim(p.name)) ELSE btrim(p.name) END, p.position FROM songs s, regexp_split_to_table(s.genre, '[,;/|]') WITH ORDINALITY p(name, position);
DELETE FROM parts WHERE name_key(name) = '';

CREATE TEMP TABLE chosen ON COMMIT DROP AS
  SELECT DISTINCT ON (kind, name_key(name)) kind, name FROM (SELECT kind, name, count(*) AS uses FROM parts GROUP BY 1, 2) n
  ORDER BY kind, name_key(name), uses DESC, name ~ '^[A-Z]' DESC, name COLLATE "C" DESC;

DROP INDEX genres_key;
DELETE FROM genres;
CREATE UNIQUE INDEX genres_key ON genres (name_key(name));
INSERT INTO artists SELECT name FROM chosen WHERE kind = 'artist';
INSERT INTO genres SELECT name FROM chosen WHERE kind = 'genre';
INSERT INTO song_artists SELECT p.song_id, a.name, min(p.position) FROM parts p JOIN artists a ON name_key(a.name) = name_key(p.name) WHERE p.kind = 'artist' GROUP BY 1, 2;
INSERT INTO song_genres SELECT p.song_id, g.name, min(p.position) FROM parts p JOIN genres g ON name_key(g.name) = name_key(p.name) WHERE p.kind = 'genre' GROUP BY 1, 2;

ALTER TABLE songs DROP COLUMN search, DROP COLUMN singer, DROP COLUMN genre;
DROP FUNCTION genre_key(text);

-- SEARCH: the words of a song now come from three tables, so triggers keep them right, also when a name is changed.
-- A name with signs is there without them too, so "kpop" finds "K-Pop".
CREATE FUNCTION song_text(song text, title text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT concat_ws(' ', title, string_agg(name, ' '), string_agg(regexp_replace(name, '[-/.]', '', 'g'), ' ') FILTER (WHERE name ~ '[-/.]'))
  FROM (SELECT name FROM song_artists WHERE song_id = song UNION ALL SELECT name FROM song_genres WHERE song_id = song) names
$$;

ALTER TABLE songs ADD COLUMN search tsvector NOT NULL DEFAULT '';
-- The first songs had their length in seconds, all later ones in milliseconds
UPDATE songs SET search = song_words(song_text(id, title)), duration = CASE WHEN duration <= 10000 THEN duration * 1000 ELSE duration END;
COMMENT ON COLUMN songs.duration IS 'In milliseconds';
CREATE INDEX songs_search ON songs USING gin (search);

CREATE FUNCTION song_title_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.search := song_words(song_text(NEW.id, NEW.title));
  RETURN NEW;
END $$;
CREATE TRIGGER songs_search_title BEFORE INSERT OR UPDATE OF title ON songs FOR EACH ROW EXECUTE FUNCTION song_title_changed();

CREATE FUNCTION song_names_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE songs SET search = song_words(song_text(id, title)) WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.song_id ELSE NEW.song_id END;
  RETURN NULL;
END $$;
CREATE TRIGGER song_artists_search AFTER INSERT OR UPDATE OR DELETE ON song_artists FOR EACH ROW EXECUTE FUNCTION song_names_changed();
CREATE TRIGGER song_genres_search AFTER INSERT OR UPDATE OR DELETE ON song_genres FOR EACH ROW EXECUTE FUNCTION song_names_changed();

-- The database plans well only when it knows how many rows there are
ANALYZE songs, artists, genres, song_artists, song_genres;
