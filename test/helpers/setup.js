// Starts the real app against temporary databases. Nothing here can reach live data, email or Cloudinary.
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server-core');

const PASSWORD = 'Correct!Pass1';
const outbox = [];
const removedFiles = [];
const removals = [];
const uploads = { url: 'https://files.test/upload', trouble: false };
let mongo;
let postgres;
let server;
let count = 0;

const freePort = () => new Promise((found) => {
  const probe = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => found(port));
  });
});

async function startPostgres() {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const port = await freePort();
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'streamflow-pg-'));
  postgres = new EmbeddedPostgres({
    databaseDir: folder, port, user: 'postgres', password: 'test', persistent: false,
    initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog() {}, onError() {},
  });
  await postgres.initialise();
  await postgres.start();
  return `postgresql://postgres:test@127.0.0.1:${port}/postgres`;
}

async function start() {
  const [url, memory] = await Promise.all([startPostgres(), MongoMemoryServer.create()]);
  mongo = memory;
  // dotenv never replaces a value that is already set, so a local .env file cannot win over these.
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: url,
    MONGO_URI: mongo.getUri('streamflow-test'),
    COPY_FROM_MONGO: '',
    ACCESS_SECRET: 'test-access-secret',
    RESET_SECRET: 'test-reset-secret',
    BASE_URL: 'http://localhost:5173',
    EMAIL_USER: 'support@example.com',
    BREVO_API_KEY: '',
    ADMIN_EMAIL: '',
    ADMIN_PASSWORD: '',
    CLOUDINARY_CLOUD_NAME: 'test-cloud',
  });

  // These two are replaced before the controllers load, so they pick up the test versions.
  require('../../utils/sendEmail').sendEmail = async (to, subject, html, { replyTo } = {}) => {
    if (outbox.trouble) return outbox.trouble();
    outbox.push({ to, subject, html, replyTo });
  };
  require('../../utils/cloudinary').uploadToCloudinary = async (file) => {
    if (uploads.trouble) throw new Error('Cloudinary is down');
    fs.rmSync(file, { force: true });
    return uploads.url;
  };

  require('../../utils/cloudinary').cloudinary.uploader.destroy = async (id, { resource_type: type }) => {
    if (removedFiles.trouble) throw new Error('Cloudinary is down');
    removedFiles.push(`${type} ${id}`);
    return { result: 'ok' };
  };
  // The answer does not wait for this work, so the tests can
  const songFiles = require('../../utils/songFiles');
  const { removeFilesOf } = songFiles;
  songFiles.removeFilesOf = (song) => {
    const work = removeFilesOf(song);
    removals.push(work);
    return work;
  };

  const app = require('../../app');
  await app.ready;
  await mongoose.connection.asPromise();
  await new Promise((ready) => { server = app.listen(0, '127.0.0.1', ready); });
}

async function stop() {
  if (server) {
    server.closeAllConnections();
    await new Promise((closed) => server.close(closed));
  }
  await mongoose.disconnect();
  await require('../../config/postgres').close();
  await Promise.all([mongo?.stop(), postgres?.stop()]);
}

/** The files removed so far, once all the work on them has ended. */
const filesRemoved = async () => {
  await Promise.all(removals);
  return [...removedFiles].sort();
};

// Every visitor gets an address of their own, so tests do not use up each other's rate limit.
function visitor(user) {
  count += 1;
  const address = `10.0.${count >> 8}.${count & 255}`;
  const token = user && require('../../utils/jwt').generateAccessToken(user);
  const send = (method) => (url) => {
    const call = request(server)[method](url).set('X-Forwarded-For', address).timeout(5000);
    return token ? call.set('Authorization', `Bearer ${token}`) : call;
  };
  return { get: send('get'), post: send('post'), put: send('put'), patch: send('patch'), delete: send('delete') };
}

async function makeUser(role = 'user', extra = {}) {
  count += 1;
  const User = require('../../models/user.Model');
  const password = await bcrypt.hash(PASSWORD, 4);
  const made = await User.create({ name: `${role} ${count}`, username: `${role}${count}`, email: `${role}${count}@example.com`, password, role });
  const user = await User.update(made._id, extra);
  return { ...made, ...user, id: made._id, password };
}

async function makeSong(owner, { totalListenSeconds = 0, ...extra } = {}) {
  count += 1;
  const Song = require('../../models/song.Model');
  const song = await Song.create({
    title: `Song ${count}`,
    genre: 'Test',
    singer: 'Test Singer',
    duration: 60,
    audioUrl: 'https://files.test/song.mp3',
    coverImageUrl: 'https://files.test/cover.jpg',
    isPrivate: false,
    uploadedBy: owner._id,
    status: 'approved',
    ...extra,
  });
  if (totalListenSeconds) await Song.addListening(song._id, totalListenSeconds, 0);
  return { ...song, id: song._id };
}

module.exports = { start, stop, visitor, makeUser, makeSong, outbox, uploads, removedFiles, filesRemoved, PASSWORD };
