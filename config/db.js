require('dotenv').config();
const mongoose = require('mongoose');
const migrate = require('../db/migrate');

/** PostgreSQL holds the data, so the server needs it. MongoDB only remembers where each player stopped, so it does not. */
module.exports = async function connectDB() {
  if (process.env.MONGO_URI) {
    mongoose.set('bufferCommands', false);
    mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 8000 })
      .then(() => console.log('✅ MongoDB connected'))
      .catch((err) => console.error('❌ MongoDB is unavailable, so players will not resume:', err.message));
  }

  await migrate();
  if (process.env.COPY_FROM_MONGO === 'true') await require('../db/copy-from-mongo')();
  console.log('✅ PostgreSQL ready');

  // A problem here must never stop the site from starting
  require('./admin')().catch((err) => console.error('Admin check failed:', err.message));
};
