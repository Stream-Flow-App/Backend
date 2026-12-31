const fs = require('node:fs/promises');
const path = require('node:path');
const { db } = require('../config/postgres');
const { cloudinary } = require('./cloudinary');

/** The sound or cover of a song in our own cloud or uploads folder. Any other address gives null, and is never removed. */
const fileAt = (url) => {
  const [, kept] = /^\/(uploads\/audio\/[\w-]+\.\w+)$/.exec(url) || [];
  if (kept) return { type: 'kept', id: kept };
  const [, cloud, type, id] = /^https:\/\/res\.cloudinary\.com\/([^/]+)\/(image|video)\/upload\/v\d+\/(streamflow\/(?:audio|covers)\/[\w-]+)\.\w+$/.exec(url) || [];
  return cloud && cloud === process.env.CLOUDINARY_CLOUD_NAME ? { type, id } : null;
};

/** Albums, playlists and profiles may show the cover of a song. The id is looked for, as one picture has an address per size. */
const isUsed = async (id) => (await db.query(
  `SELECT EXISTS (SELECT 1 FROM songs WHERE position($1 IN audio_url) > 0 OR position($1 IN cover_image_url) > 0)
       OR EXISTS (SELECT 1 FROM albums WHERE position($1 IN cover) > 0)
       OR EXISTS (SELECT 1 FROM playlists WHERE position($1 IN cover) > 0)
       OR EXISTS (SELECT 1 FROM users WHERE position($1 IN profile_img) > 0) AS used`, [id])).rows[0].used;

const remove = ({ type, id }) => (type === 'kept'
  ? fs.rm(path.join(__dirname, '..', id), { force: true })
  : cloudinary.uploader.destroy(id, { resource_type: type, invalidate: true }));

/** Removes the files a song no longer has, unless something else shows them. A failure is only logged: the song is saved or gone already. */
exports.removeFilesOf = (song) => Promise.all([song.audioUrl, song.coverImageUrl].map(async (url) => {
  const file = fileAt(url);
  try {
    if (file && !await isUsed(file.id)) await remove(file);
  } catch (error) {
    console.error(`Could not remove ${file.id}:`, error?.message || error);
  }
}));
