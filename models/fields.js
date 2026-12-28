// Column names in the database, and the names the website already uses.
const USER = `u.id AS "_id", u.name, u.username, u.phone, u.profile_img AS "profileImg", u.role, u.banned_until AS "bannedUntil",
  u.token_version AS "tokenVersion", u.is_active AS "isActive", u.suspended_by_admin AS "suspendedByAdmin", u.last_login AS "lastLogin", u.created_at AS "createdAt", u.updated_at AS "updatedAt"`;

// Accounts the staff closed. PostgreSQL looks them up once per question, not once per song.
const CLOSED = '(SELECT id FROM users WHERE NOT is_active)';

const namesOf = (links) => `ARRAY(SELECT n.name FROM ${links} n WHERE n.song_id = s.id ORDER BY n.position)`;
const SONG = `s.id AS "_id", s.title, ${namesOf('song_artists')} AS artists, ${namesOf('song_genres')} AS genres, s.category, s.duration, s.audio_url AS "audioUrl", s.cover_image_url AS "coverImageUrl",
  s.is_private AS "isPrivate", s.status, s.listen_times AS "listenTimes", s.uploaded_by IN ${CLOSED} AS "isHidden", s.created_at AS "createdAt"`;

/** Adds the names as one text too, for pages and apps from before the lists. */
const withText = (song) => song && { ...song, singer: song.artists.join(', '), genre: song.genres.join(', ') };

// What each reader may see about the person who owns something.
const owner = (extra = '') => `json_build_object('_id', u.id, 'name', u.name, 'username', u.username, 'profileImg', u.profile_img${extra})`;
const OWNER = {
  public: owner(),
  staff: owner(`, 'email', u.email`),
  review: owner(`, 'email', u.email, 'role', u.role`),
};

/** Turns { isPrivate: true } into SET is_private = $2, for the columns a model allows. Skips what is undefined. */
const setters = (columns, fields, first) => {
  const names = Object.keys(fields).filter((k) => columns[k] && fields[k] !== undefined);
  return { sql: names.map((k, i) => `${columns[k]} = $${first + i}`), values: names.map((k) => fields[k]) };
};

/** Text for ILIKE where % and _ mean themselves. */
const contains = (text) => `%${String(text ?? '').slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`;

module.exports = { USER, SONG, withText, CLOSED, OWNER, setters, contains };
