const { db, tx } = require('../config/postgres');
const StaffAction = require('./staffAction.Model');
const Notification = require('./notification.Model');
const refuse = require('../utils/refuse');
const { mayManage } = require('../utils/access');
const albums = require('./songList')({ table: 'albums', songs: 'album_songs', key: 'album_id' });

/** The cover of an album `a`: its own, or the one of its first song. */
const COVER = `COALESCE(NULLIF(a.cover, 'No Cover'),
  (SELECT s.cover_image_url FROM album_songs ls JOIN songs s ON s.id = ls.song_id WHERE ls.album_id = a.id ORDER BY ls.position LIMIT 1), 'No Cover')`;

const isLive = (album) => album.isPublic && album.status === 'approved' && !album.isHidden;

/**
 * Albums as their artist sees them: with the edit that waits for review, or was rejected, in place of the public version.
 * The edit is a row of its own, but its id never leaves this file.
 */
const withDrafts = async (list, options) => {
  const { rows } = await db.query('SELECT id, draft_of FROM albums WHERE draft_of = ANY($1)', [list.map((a) => a._id)]);
  if (!rows.length) return list;
  const drafts = new Map((await albums.find('l.id = ANY($1)', [rows.map((r) => r.id)], options)).map((d) => [d._id, d]));
  const draftOf = new Map(rows.map((r) => [r.draft_of, drafts.get(r.id)]));
  return list.map((a) => (draftOf.has(a._id) ? { ...draftOf.get(a._id), _id: a._id, createdAt: a.createdAt, isLive: isLive(a) } : a));
};

/** The album and its waiting edit. Nobody else can change either until this transaction ends. */
const lock = async (client, id) => {
  const read = async (where) => (await client.query(`SELECT id AS "_id", name, owner_id AS owner, status, is_public AS "isPublic" FROM albums WHERE ${where} FOR UPDATE`, [id])).rows[0];
  return { album: await read('id = $1 AND draft_of IS NULL'), draft: await read('draft_of = $1') };
};

/** The edit becomes the album. Its songs move over, so nothing is copied. */
const publish = async (client, id, draftId) => {
  await client.query(
    `UPDATE albums a SET name = d.name, description = d.description, cover = d.cover, is_public = d.is_public, updated_at = now() FROM albums d WHERE a.id = $1 AND d.id = $2`, [id, draftId]);
  await client.query('DELETE FROM album_songs WHERE album_id = $1', [id]);
  await client.query('UPDATE album_songs SET album_id = $1 WHERE album_id = $2', [id, draftId]);
  await client.query('DELETE FROM albums WHERE id = $1', [draftId]);
};

const startDraft = async (client, id) => {
  const { rows } = await client.query(
    `INSERT INTO albums (name, owner_id, cover, description, is_public, status, draft_of)
     SELECT name, owner_id, cover, description, is_public, 'pending', id FROM albums WHERE id = $1 RETURNING id`, [id]);
  await client.query('INSERT INTO album_songs (album_id, song_id, position) SELECT $1, song_id, position FROM album_songs WHERE album_id = $2', [rows[0].id, id]);
  return rows[0].id;
};

/**
 * Edits an album. `needsReview` is true for an artist and false for the staff.
 * While an album is public, an artist's edit goes to a draft and the album stays as it is. The staff change what they see:
 * the edit that waits for review if there is one, otherwise the album.
 */
const edit = (id, { needsReview, isOwner, hide }, change) => tx(async (client) => {
  const { album, draft } = await lock(client, id);
  if (!album) return null;
  let target = draft && (isOwner || draft.status === 'pending') ? draft._id : id;
  if (hide) {
    // Making an album private does not wait for anybody. An artist takes the open edit along, which is then reviewed with the album.
    if (draft && needsReview) await publish(client, id, draft._id);
    else if (draft) await client.query('UPDATE albums SET is_public = false WHERE id = $1', [draft._id]);
    target = id;
  }
  const open = async () => {
    if (needsReview && !hide && target === id && isLive(album)) target = await startDraft(client, id);
    return target;
  };
  return change(client, { target, open, review: needsReview ? { status: 'pending' } : {} });
});

const has = async (client, id, songId) => (await client.query('SELECT 1 FROM album_songs WHERE album_id = $1 AND song_id = $2', [id, songId])).rowCount > 0;

module.exports = {
  ...albums,
  COVER,
  isLive,
  withDrafts,
  byId: async (id, options) => (await albums.find('l.id = $1 AND l.draft_of IS NULL', [String(id)], options))[0] || null,

  /** The albums of the artist who is asking. */
  mine: async (userId, options) => withDrafts(await albums.find('l.owner_id = $1 AND l.draft_of IS NULL', [userId], options), options),

  /** New albums and edits of public ones, under the id of the album. */
  pendingFor: async (viewer, page) => {
    const { items, total } = await albums.pendingFor(viewer, page);
    const { rows } = await db.query('SELECT id, draft_of FROM albums WHERE id = ANY($1) AND draft_of IS NOT NULL', [items.map((a) => a._id)]);
    const albumOf = new Map(rows.map((r) => [r.id, r.draft_of]));
    return { total, items: items.map((a) => ({ ...a, _id: albumOf.get(a._id) || a._id, isEdit: albumOf.has(a._id) })) };
  },

  update: (id, fields, ids, who) => edit(id, { ...who, hide: fields.isPublic === false }, async (client, { open, review }) => {
    await albums.updateWith(client, await open(), { ...fields, ...review }, ids);
    return true;
  }),

  /** False when the song is already there, and then nothing is sent to review. */
  addSong: (id, song, who) => edit(id, who, async (client, { target, open, review }) => {
    if (await has(client, target, song._id)) return false;
    await albums.addSongWith(client, await open(), song);
    await albums.updateWith(client, await open(), review);
    return true;
  }),
  removeSong: (id, songId, who) => edit(id, who, async (client, { target, open, review }) => {
    if (!await has(client, target, songId)) return false;
    await albums.removeSongWith(client, await open(), songId);
    await albums.updateWith(client, await open(), review);
    return true;
  }),

  /** Approves or rejects the edit that waits, or else the album itself. A rejected edit leaves the public album alone. */
  review: (id, staff, status, reason) => tx(async (client) => {
    const { album, draft } = await lock(client, id);
    if (!album) return false;
    const { rows: [owner] } = await client.query('SELECT id AS "_id", role FROM users WHERE id = $1', [album.owner]);
    if (!mayManage(staff, owner)) throw refuse(403, 'You cannot manage an album of the staff.');
    if (!draft && album.status === status) return true; // answered already
    if (status === 'approved' && draft) await publish(client, id, draft._id);
    const target = status === 'rejected' && draft?.status === 'pending' ? draft._id : id;
    await client.query('UPDATE albums SET status = $2, updated_at = now() WHERE id = $1', [target, status]);

    const isEdit = !!draft && (status === 'approved' || target !== id);
    const name = (isEdit ? draft : album).name;
    await StaffAction.record(client, staff, status === 'approved' ? 'approve_album' : 'reject_album', { type: 'album', _id: id, name }, { ...(isEdit && { edit: true }), ...(reason && { reason }) });
    if (owner._id !== staff._id) {
      const what = isEdit ? `Your edit of "${name}"` : `"${name}"`;
      await Notification.send(client, owner._id, status === 'approved'
        ? { title: 'Album approved', message: `${what} is approved.`, type: 'success' }
        : { title: 'Album not approved', message: `${what} was not approved.${reason ? ` Reason: ${reason}` : ''}`, type: 'warning' });
    }
    return true;
  }),

  /** People who saved the album keep its public version, as an ordinary playlist with the same id. */
  remove: (id) => tx(async (client) => {
    const { album } = await lock(client, id);
    if (!album) return false;
    if (isLive(album)) {
      await client.query(
        `INSERT INTO playlists (id, name, owner_id, cover, description, created_at)
         SELECT v.id, a.name, v.user_id, ${COVER}, a.description, v.created_at FROM saved_albums v JOIN albums a ON a.id = v.album_id WHERE a.id = $1`, [id]);
      await client.query(
        `INSERT INTO playlist_songs (playlist_id, song_id, position)
         SELECT v.id, ls.song_id, ls.position FROM saved_albums v JOIN album_songs ls ON ls.album_id = v.album_id WHERE v.album_id = $1`, [id]);
    }
    await client.query('DELETE FROM albums WHERE id = $1', [id]); // its edit and the links to it go too
    return true;
  }),
};
