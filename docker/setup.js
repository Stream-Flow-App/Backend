// Runs before the server and ends: brings the tables up to date and, in an empty database, adds the demo music and the admin.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const migrate = require('../db/migrate');
const { db, close } = require('../config/postgres');
const User = require('../models/user.Model');
const Song = require('../models/song.Model');
const Album = require('../models/album.Model');
const hash = require('../utils/hash');
const secureAdmin = require('../config/admin');

const DEMO = path.join(__dirname, 'demo');
const UPLOADS = path.join(__dirname, '..', 'uploads');
const at = (username) => `${username}@streamflow.local`;

/** The invented artists of demo/catalogue.js with their songs and albums. The first one can sign in, to try the artist's side. */
async function addDemo(password) {
  const { artists } = require('./demo/catalogue');
  // A first start that was cut off halfway begins again
  await db.query('DELETE FROM users WHERE email = ANY($1)', [artists.map((a) => at(a.username))]);
  for (const kind of ['audio', 'profiles']) fs.cpSync(path.join(DEMO, 'files', kind), path.join(UPLOADS, kind), { recursive: true });

  for (const [i, { name, username, album, songs }] of artists.entries()) {
    const secret = await hash.hashPassword(i ? crypto.randomBytes(32).toString('hex') : password);
    const owner = await User.create({ name, username, email: at(username), password: secret, role: 'artist', profileImg: `/uploads/profiles/demo-${username}.webp` });
    const ids = [];
    for (const { file, title, genre, singer = name, seconds } of songs) {
      const song = await Song.create({
        title, genre, singer, duration: seconds * 1000, audioUrl: `/uploads/audio/demo-${file}.mp3`, coverImageUrl: `/uploads/audio/demo-${file}.webp`,
        isPrivate: false, status: 'approved', uploadedBy: owner._id,
      });
      ids.push(song._id);
    }
    await Album.create(owner._id, { ...album, isPublic: true, status: 'approved', cover: `/uploads/audio/demo-${songs[0].file}.webp` }, ids);
  }
  console.log(`Demo music added: ${artists.length} artists.`);
}

(async () => {
  await migrate();
  const { rowCount: hasAdmin } = await db.query("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1");
  if (hasAdmin) return;
  const password = process.env.ADMIN_PASSWORD || fs.readFileSync('/keys/admin', 'utf8').trim();
  if (process.env.DEMO !== 'false') await addDemo(password);
  // Last, because an admin means that the first start was finished
  Object.assign(process.env, { ADMIN_EMAIL: process.env.ADMIN_EMAIL || at('admin'), ADMIN_PASSWORD: password });
  await secureAdmin();
})().catch((err) => {
  console.error('The first start did not finish:', err);
  process.exitCode = 1;
}).finally(close);
