const mongoose = require('mongoose');
const { db, tx } = require('../config/postgres');
const names = require('../models/songNames');

const id = (value) => (value ? String(value) : null);
const text = (value, otherwise) => (typeof value === 'string' && value.trim() ? value : otherwise);
/** Each id once, at the place where it came first. */
const once = (ids) => [...new Set((ids || []).map(id))];
const atLeastZero = (value) => Math.max(0, Number(value) || 0);
/** The first songs had their length in seconds, later ones in milliseconds. */
const inMs = (length) => (Number(length) > 10000 ? Number(length) : (Number(length) || 0) * 1000);

/**
 * Copies the old MongoDB data into empty PostgreSQL tables. It never changes or deletes the old data.
 * Everything is copied together or not at all, and it does nothing once PostgreSQL has users.
 */
module.exports = async function copyFromMongo() {
  if ((await db.query('SELECT 1 FROM users LIMIT 1')).rowCount) {
    console.log('Copy skipped: PostgreSQL already has data.');
    return null;
  }
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is missing, so there is nothing to copy from');
  if (mongoose.connection.readyState !== 1) await mongoose.connection.asPromise();
  const read = (name) => mongoose.connection.db.collection(name).find().sort({ _id: 1 }).toArray();
  const [users, songs, albums, playlists, applications, notifications] = await Promise.all(
    ['users', 'audios', 'albums', 'playlists', 'artistapplications', 'notifications'].map(read));
  if (!users.length) throw new Error('MongoDB has no users. Check that MONGO_URI names the right database');

  const report = {};
  await tx(async (client) => {
    /** Adds many rows with one query. Rows that break a rule of uniqueness, or point to nobody, are left out and counted. */
    const add = async (table, columns, rows, valid = 'true') => {
      const names = Object.keys(columns);
      const { rowCount } = await client.query(
        `INSERT INTO ${table} (${names.join(', ')}) SELECT ${names.map((n) => `r.${n}`).join(', ')}
         FROM jsonb_to_recordset($1::jsonb) AS r(${names.map((n) => `${n} ${columns[n]}`).join(', ')}) WHERE ${valid} ON CONFLICT DO NOTHING`,
        [JSON.stringify(rows)]);
      report[table] = { found: rows.length, copied: rowCount };
    };
    const exists = (table, column) => `EXISTS (SELECT 1 FROM ${table} x WHERE x.id = r.${column})`;
    const dates = (doc) => {
      const created = doc.createdAt || doc._id.getTimestamp();
      return { created_at: created, updated_at: doc.updatedAt || created };
    };
    const DATES = { created_at: 'timestamptz', updated_at: 'timestamptz' };

    await add('users', {
      id: 'text', name: 'text', username: 'text', email: 'text', password: 'text', phone: 'text', profile_img: 'text', role: 'text',
      is_active: 'boolean', banned_until: 'timestamptz', token_version: 'integer', last_login: 'timestamptz', ...DATES,
    }, users.map((u) => {
      const username = text(u.username, `user-${u._id}`).trim().toLowerCase();
      return {
        id: id(u._id), username, name: u.name?.trim().length >= 2 ? u.name.trim() : username, email: u.email.trim().toLowerCase(), password: u.password,
        phone: u.phone === 'No Phone Number' ? null : text(u.phone, null), profile_img: text(u.profileImg, 'No Profile Picture'), role: u.role || 'user',
        is_active: u.isActive !== false, banned_until: u.bannedUntil || null, token_version: u.tokenVersion || 0, last_login: u.lastLogin || dates(u).created_at, ...dates(u),
      };
    }));

    await add('songs', {
      id: 'text', title: 'text', category: 'text', duration: 'double precision', audio_url: 'text', cover_image_url: 'text',
      is_private: 'boolean', status: 'text', uploaded_by: 'text', listen_times: 'integer', total_listen_seconds: 'double precision', created_at: 'timestamptz',
    }, songs.map((s) => ({
      id: id(s._id), title: s.title, category: s.category || 'song', duration: inMs(s.duration),
      audio_url: s.audioUrl, cover_image_url: s.coverImageUrl, is_private: !!s.isPrivate, status: s.status || 'pending', uploaded_by: id(s.uploadedBy),
      listen_times: Math.round(atLeastZero(s.listenTimes)), total_listen_seconds: atLeastZero(s.totalListenSeconds), created_at: dates(s).created_at,
    })), exists('users', 'uploaded_by'));
    const copied = new Set((await client.query('SELECT id FROM songs')).rows.map((r) => r.id));
    for (const s of songs.filter((one) => copied.has(id(one._id)))) {
      await names.link(client, id(s._id), 'artists', await names.read('artists', s.singer || 'Unknown Artist', client));
      await names.link(client, id(s._id), 'genres', await names.read('genres', s.genre || 'Unknown Genre', client));
    }

    // The date keeps the order in which the songs were liked
    const start = Date.now();
    await add('favorites', { user_id: 'text', song_id: 'text', created_at: 'timestamptz' },
      users.flatMap((u) => once(u.favorites).map((song, i) => ({ user_id: id(u._id), song_id: song, created_at: new Date(start + i) }))),
      `${exists('users', 'user_id')} AND ${exists('songs', 'song_id')}`);

    const LIST = { id: 'text', name: 'text', owner_id: 'text', cover: 'text', description: 'text', is_public: 'boolean', status: 'text', ...DATES };
    const list = (l) => ({
      id: id(l._id), name: l.name, owner_id: id(l.owner), cover: text(l.cover, 'No Cover'), description: text(l.description, 'No Description'),
      is_public: !!l.isPublic, status: l.status, ...dates(l),
    });
    const entries = (lists, key) => lists.flatMap((l) => once(l.audio).map((song, i) => ({ [key]: id(l._id), song_id: song, position: i + 1 })));

    await add('albums', LIST, albums.map((a) => ({ ...list(a), status: a.status || 'pending' })), exists('users', 'owner_id'));
    await add('album_songs', { album_id: 'text', song_id: 'text', position: 'integer' }, entries(albums, 'album_id'), `${exists('albums', 'album_id')} AND ${exists('songs', 'song_id')}`);

    // A saved copy of an album people can open becomes a link to it. Of any other album, the copy stays an ordinary playlist.
    const open = new Set(albums.filter((a) => a.isPublic && a.status === 'approved').map((a) => id(a._id)));
    const [saved, own] = [playlists.filter((p) => open.has(id(p.originalId))), playlists.filter((p) => !open.has(id(p.originalId)))];
    await add('saved_albums', { id: 'text', user_id: 'text', album_id: 'text', created_at: 'timestamptz' },
      saved.map((p) => ({ id: id(p._id), user_id: id(p.owner), album_id: id(p.originalId), created_at: dates(p).created_at })), `${exists('users', 'user_id')} AND ${exists('albums', 'album_id')}`);
    await add('playlists', LIST, own.map((p) => ({ ...list(p), status: p.status || 'approved' })), exists('users', 'owner_id'));
    await add('playlist_songs', { playlist_id: 'text', song_id: 'text', position: 'integer' }, entries(own, 'playlist_id'), `${exists('playlists', 'playlist_id')} AND ${exists('songs', 'song_id')}`);
    await client.query(
      `UPDATE playlists p SET source_playlist_id = o.id
       FROM jsonb_to_recordset($1::jsonb) AS r(id text, source text) JOIN playlists o ON o.id = r.source WHERE p.id = r.id`,
      [JSON.stringify(own.filter((p) => p.originalId).map((p) => ({ id: id(p._id), source: id(p.originalId) })))]);

    await add('artist_applications', {
      id: 'text', user_id: 'text', bio: 'text', social_links: 'jsonb', portfolio_links: 'jsonb', status: 'text', reviewed_by: 'text', review_notes: 'text', ...DATES,
    }, applications.map((a) => ({
      id: id(a._id), user_id: id(a.user), bio: a.bio || '', social_links: a.socialLinks || {}, portfolio_links: a.portfolioLinks || {}, status: a.status || 'pending',
      reviewed_by: users.some((u) => id(u._id) === id(a.reviewedBy)) ? id(a.reviewedBy) : null, review_notes: a.reviewNotes ?? null, ...dates(a),
    })), exists('users', 'user_id'));

    await add('notifications', { id: 'text', user_id: 'text', title: 'text', message: 'text', type: 'text', is_read: 'boolean', ...DATES },
      notifications.map((n) => ({ id: id(n._id), user_id: id(n.user), title: n.title, message: n.message, type: n.type || 'info', is_read: !!n.isRead, ...dates(n) })),
      exists('users', 'user_id'));
  });

  // Where each player stopped moves to a small collection of its own
  const PlayerState = require('../models/playerState.Model');
  const states = users.filter((u) => u.lastPlayback?.songId).map(({ _id, lastPlayback: p }) => ({
    updateOne: {
      filter: { _id: id(_id) },
      update: { $setOnInsert: { songId: id(p.songId), currentTime: atLeastZero(p.currentTime), queue: (p.queue || []).map(id) } },
      upsert: true,
    },
  }));
  if (states.length) await PlayerState.bulkWrite(states);

  for (const [table, { found, copied }] of Object.entries(report)) {
    console.log(`Copied ${table}: ${copied} of ${found}${copied < found ? '  (the rest repeat another row, or point to something that was deleted)' : ''}`);
  }
  return report;
};

// npm run copy-data
if (require.main === module) {
  require('dotenv').config();
  mongoose.connect(process.env.MONGO_URI)
    .then(() => require('./migrate')())
    .then(() => module.exports())
    .catch((err) => { console.error('Nothing was copied:', err.message); process.exitCode = 1; })
    .finally(async () => { await mongoose.disconnect(); await require('../config/postgres').close(); });
}
