-- Ids keep the 24-character shape they had in MongoDB, so old links and sign-ins still work.
CREATE FUNCTION new_id() RETURNS text LANGUAGE sql VOLATILE
  AS $$ SELECT substr(md5(gen_random_uuid()::text), 1, 24) $$;

-- Lower case without accents, so "beyonce" finds "Beyoncé".
CREATE FUNCTION plain(value text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT translate(lower(value), 'àáâãäåèéêëìíîïòóôõöùúûüñçýÿ', 'aaaaaaeeeeiiiiooooouuuuncyy') $$;

CREATE TABLE users (
  id            text PRIMARY KEY DEFAULT new_id(),
  name          text NOT NULL CHECK (char_length(name) >= 2),
  username      text NOT NULL UNIQUE CHECK (username = lower(username)),
  email         text NOT NULL UNIQUE CHECK (email = lower(email)),
  password      text NOT NULL,
  phone         text NOT NULL DEFAULT 'No Phone Number',
  profile_img   text NOT NULL DEFAULT 'No Profile Picture',
  role          text NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'artist', 'moderator', 'admin')),
  is_active     boolean NOT NULL DEFAULT true,
  banned_until  timestamptz,
  -- Goes up when the password changes. Tokens made for an older number stop working.
  token_version integer NOT NULL DEFAULT 0,
  last_login    timestamptz NOT NULL DEFAULT now(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX users_role ON users (role, created_at);

-- One sign-in per device and address.
CREATE TABLE sessions (
  id      text PRIMARY KEY DEFAULT new_id(),
  user_id text NOT NULL REFERENCES users ON DELETE CASCADE,
  token   text NOT NULL,
  expires timestamptz NOT NULL,
  device  text NOT NULL,
  os      text,
  browser text,
  ip      text NOT NULL,
  UNIQUE (user_id, ip, device)
);

CREATE TABLE songs (
  id                   text PRIMARY KEY DEFAULT new_id(),
  title                text NOT NULL CHECK (title <> ''),
  singer               text NOT NULL CHECK (singer <> ''),
  genre                text NOT NULL CHECK (genre <> ''),
  category             text NOT NULL DEFAULT 'song' CHECK (category IN ('song', 'podcast', 'audiobook')),
  duration             double precision NOT NULL,
  audio_url            text NOT NULL,
  cover_image_url      text NOT NULL,
  is_private           boolean NOT NULL DEFAULT false,
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  uploaded_by          text NOT NULL REFERENCES users ON DELETE CASCADE,
  listen_times         integer NOT NULL DEFAULT 0 CHECK (listen_times >= 0),
  total_listen_seconds double precision NOT NULL DEFAULT 0 CHECK (total_listen_seconds >= 0),
  created_at           timestamptz NOT NULL DEFAULT now(),
  search               tsvector GENERATED ALWAYS AS (to_tsvector('english'::regconfig, plain(title || ' ' || singer || ' ' || genre))) STORED
);
-- The public list reads only these rows, newest first, so they get an index of their own.
CREATE INDEX songs_public ON songs (created_at DESC, id DESC) WHERE status = 'approved' AND NOT is_private;
CREATE INDEX songs_by_owner ON songs (uploaded_by, created_at DESC);
CREATE INDEX songs_waiting ON songs (created_at DESC) WHERE status = 'pending';
CREATE INDEX songs_search ON songs USING gin (search);

CREATE TABLE favorites (
  user_id    text NOT NULL REFERENCES users ON DELETE CASCADE,
  song_id    text NOT NULL REFERENCES songs ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, song_id)
);
CREATE INDEX favorites_by_song ON favorites (song_id);

CREATE TABLE albums (
  id          text PRIMARY KEY DEFAULT new_id(),
  name        text NOT NULL CHECK (name <> ''),
  owner_id    text NOT NULL REFERENCES users ON DELETE CASCADE,
  cover       text NOT NULL DEFAULT 'No Cover',
  description text NOT NULL DEFAULT 'No Description',
  is_public   boolean NOT NULL DEFAULT false,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX albums_by_owner ON albums (owner_id, created_at DESC);
CREATE INDEX albums_public ON albums (created_at DESC) WHERE is_public AND status = 'approved';

CREATE TABLE album_songs (
  album_id text NOT NULL REFERENCES albums ON DELETE CASCADE,
  song_id  text NOT NULL REFERENCES songs ON DELETE CASCADE,
  position integer NOT NULL,
  PRIMARY KEY (album_id, song_id)
);
CREATE INDEX album_songs_by_song ON album_songs (song_id);

CREATE TABLE playlists (
  id                 text PRIMARY KEY DEFAULT new_id(),
  name               text NOT NULL CHECK (name <> ''),
  owner_id           text NOT NULL REFERENCES users ON DELETE CASCADE,
  cover              text NOT NULL DEFAULT 'No Cover',
  description        text NOT NULL DEFAULT 'No Description',
  is_public          boolean NOT NULL DEFAULT false,
  is_album           boolean NOT NULL DEFAULT false,
  status             text NOT NULL DEFAULT 'approved' CHECK (status IN ('pending', 'approved', 'rejected')),
  -- Where a saved copy came from: an album or another playlist, never both.
  source_album_id    text REFERENCES albums ON DELETE SET NULL,
  source_playlist_id text REFERENCES playlists ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (source_album_id IS NULL OR source_playlist_id IS NULL)
);
CREATE INDEX playlists_by_owner ON playlists (owner_id, created_at DESC);
CREATE INDEX playlists_public ON playlists (created_at DESC) WHERE is_public AND status = 'approved';
CREATE INDEX playlists_by_album ON playlists (source_album_id) WHERE source_album_id IS NOT NULL;
CREATE INDEX playlists_by_source ON playlists (source_playlist_id) WHERE source_playlist_id IS NOT NULL;

CREATE TABLE playlist_songs (
  playlist_id text NOT NULL REFERENCES playlists ON DELETE CASCADE,
  song_id     text NOT NULL REFERENCES songs ON DELETE CASCADE,
  position    integer NOT NULL,
  PRIMARY KEY (playlist_id, song_id)
);
CREATE INDEX playlist_songs_by_song ON playlist_songs (song_id);

-- One application per person.
CREATE TABLE artist_applications (
  id              text PRIMARY KEY DEFAULT new_id(),
  user_id         text NOT NULL UNIQUE REFERENCES users ON DELETE CASCADE,
  bio             text NOT NULL,
  social_links    jsonb NOT NULL DEFAULT '{}',
  portfolio_links jsonb NOT NULL DEFAULT '{}',
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by     text REFERENCES users ON DELETE SET NULL,
  review_notes    text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
  id         text PRIMARY KEY DEFAULT new_id(),
  user_id    text NOT NULL REFERENCES users ON DELETE CASCADE,
  title      text NOT NULL,
  message    text NOT NULL,
  type       text NOT NULL DEFAULT 'info' CHECK (type IN ('info', 'success', 'warning', 'error')),
  is_read    boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_by_user ON notifications (user_id, created_at DESC);

-- Supabase opens the public schema through its own web API. With row security on and no policies,
-- that API returns nothing, and only this server, which owns the tables, can read them.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE songs ENABLE ROW LEVEL SECURITY;
ALTER TABLE favorites ENABLE ROW LEVEL SECURITY;
ALTER TABLE albums ENABLE ROW LEVEL SECURITY;
ALTER TABLE album_songs ENABLE ROW LEVEL SECURITY;
ALTER TABLE playlists ENABLE ROW LEVEL SECURITY;
ALTER TABLE playlist_songs ENABLE ROW LEVEL SECURITY;
ALTER TABLE artist_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
