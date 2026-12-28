const { db } = require('../config/postgres');
const { cloudinary } = require('./cloudinary');

/** The sound or cover of a song in our own cloud. Any other address gives null, and is never removed. */
const fileAt = (url) => {
  const [, cloud, type, id] = /^https:\/\/res\.cloudinary\.com\/([^/]+)\/(image|video)\/upload\/v\d+\/(streamflow\/(?:audio|covers)\/[\w-]+)\.\w+$/.exec(url) || [];
  return cloud && cloud === process.env.CLOUDINARY_CLOUD_NAME ? { type, id } : null;
};

/** Albums, playlists and profiles may show the cover of a song. The id is looked for, as one picture has an address per size. */
const isUsed = async (id) => (await db.query(
  `SELECT EXISTS (SELECT 1 FROM songs WHERE position($1 IN audio_url) > 0 OR position($1 IN cover_image_url) > 0)
       OR EXISTS (SELECT 1 FROM albums WHERE position($1 IN cover) > 0)
       OR EXISTS (SELECT 1 FROM playlists WHERE position($1 IN cover) > 0)
       OR EXISTS (SELECT 1 FROM users WHERE position($1 IN profile_img) > 0) AS used`, [id])).rows[0].used;

/** Removes the files a song no longer has, unless something else shows them. A failure is only logged: the song is saved or gone already. */
exports.removeFilesOf = (song) => Promise.all([song.audioUrl, song.coverImageUrl].map(async (url) => {
  const file = fileAt(url);
  try {
    if (file && !await isUsed(file.id)) await cloudinary.uploader.destroy(file.id, { resource_type: file.type, invalidate: true });
  } catch (error) {
    console.error(`Could not remove ${file.id} from Cloudinary:`, error?.message || error);
  }
}));
