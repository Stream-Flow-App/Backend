const mongoose = require('mongoose');

/**
 * Where each person's player stopped. This stays in MongoDB: it is one small document per person,
 * replaced as a whole every few seconds, and nothing else refers to it.
 */
const PlayerState = mongoose.model('PlayerState', new mongoose.Schema({
  _id: String, // the user's id
  songId: String,
  currentTime: { type: Number, default: 0 },
  queue: [String],
  isShuffled: { type: Boolean, default: false },
  originalQueue: [String], // the order before shuffling, to go back to it
  version: Number, // goes up with every save, so an outdated tab can be recognised
  savedBy: String, // the browser tab that saved last
}, { timestamps: true }));

module.exports = PlayerState;
