// Starts the real app against a temporary database. Nothing here can reach the live database, email or Cloudinary.
const fs = require('node:fs');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server-core');

const PASSWORD = 'Correct!Pass1';
const outbox = [];
let database;
let server;
let count = 0;

async function start() {
  database = await MongoMemoryServer.create();
  // dotenv never replaces a value that is already set, so a local .env file cannot win over these.
  Object.assign(process.env, {
    NODE_ENV: 'test',
    MONGO_URI: database.getUri('streamflow-test'),
    ACCESS_SECRET: 'test-access-secret',
    REFRESH_SECRET: 'test-refresh-secret',
    RESET_SECRET: 'test-reset-secret',
    BASE_URL: 'http://localhost:5173',
    ADMIN_EMAIL: '',
    ADMIN_PASSWORD: '',
  });

  // These two are replaced before the controllers load, so they pick up the test versions.
  require('../../utils/sendEmail').sendEmail = async (to, subject, html) => { outbox.push({ to, subject, html }); };
  require('../../utils/cloudinary').uploadToCloudinary = async (file) => {
    fs.rmSync(file, { force: true });
    return 'https://files.test/upload';
  };

  const app = require('../../app');
  await mongoose.connection.asPromise();
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  await new Promise((ready) => { server = app.listen(0, '127.0.0.1', ready); });
}

async function stop() {
  if (server) {
    server.closeAllConnections();
    await new Promise((closed) => server.close(closed));
  }
  await mongoose.disconnect();
  if (database) await database.stop();
}

// Every visitor gets an address of their own, so tests do not use up each other's rate limit.
function visitor(user) {
  count += 1;
  const address = `10.0.${count >> 8}.${count & 255}`;
  const token = user && require('../../utils/jwt').generateAccessToken(user);
  const send = (method) => (path) => {
    const call = request(server)[method](path).set('X-Forwarded-For', address).timeout(5000);
    return token ? call.set('Authorization', `Bearer ${token}`) : call;
  };
  return { get: send('get'), post: send('post'), put: send('put'), patch: send('patch'), delete: send('delete') };
}

async function makeUser(role = 'user', extra = {}) {
  count += 1;
  const User = require('../../models/user.Model');
  return User.create({
    name: `${role} ${count}`,
    username: `${role}${count}`,
    email: `${role}${count}@example.com`,
    password: await bcrypt.hash(PASSWORD, 4),
    role,
    ...extra,
  });
}

async function makeSong(owner, extra = {}) {
  count += 1;
  const Audio = require('../../models/audio.Model');
  return Audio.create({
    title: `Song ${count}`,
    genre: 'Test',
    singer: 'Test Singer',
    duration: 60,
    audioUrl: 'https://files.test/song.mp3',
    coverImageUrl: 'https://files.test/cover.jpg',
    uploadedBy: owner._id,
    status: 'approved',
    ...extra,
  });
}

module.exports = { start, stop, visitor, makeUser, makeSong, outbox, PASSWORD };
