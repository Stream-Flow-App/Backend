-- A song keeps each word twice: its stem, so "lights" finds "Light", and as it is written, so "runnin" finds "Running".
-- Signs become spaces, so each half of "AC/DC" is a word.
CREATE FUNCTION song_words(value text) RETURNS tsvector LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT to_tsvector('english', w) || to_tsvector('simple', w) FROM (SELECT translate(plain(value), './\-_@:', '       ') AS w) t $$;

-- The query for words that may be unfinished: the stem as a whole word, or a word that starts as it was typed.
-- Small words such as "the" count only when there is nothing else.
CREATE FUNCTION song_query(words text[], need_all boolean) RETURNS tsquery LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  WITH asked AS (
    SELECT to_tsquery('english', plain(word)) AS stem, to_tsquery('simple', plain(word) || ':*') AS spelling FROM unnest(words) word
  )
  SELECT string_agg('(' || (CASE WHEN spelling::text = stem::text || ':*' THEN spelling ELSE stem || spelling END)::text || ')', CASE WHEN need_all THEN ' & ' ELSE ' | ' END)::tsquery
  FROM asked WHERE numnode(stem) > 0 OR NOT EXISTS (SELECT 1 FROM asked WHERE numnode(stem) > 0)
$$;

ALTER TABLE songs DROP COLUMN search;
ALTER TABLE songs ADD COLUMN search tsvector GENERATED ALWAYS AS (song_words(title || ' ' || singer || ' ' || genre)) STORED;
CREATE INDEX songs_search ON songs USING gin (search);
