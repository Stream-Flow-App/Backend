const Song = require('../models/song.Model');
const reasonOf = require('../utils/reason');

// Express passes a failed handler, or a refusal, to the error handler in app.js

/** Songs that wait for review. Roles: Admin, Moderator */
exports.getPendingAudios = async (req, res) => {
  const audios = await Song.pendingFor(req.user);
  res.status(200).json({ success: true, count: audios.length, audios });
};

/** Approves or rejects a song. Roles: Admin, Moderator */
exports.updateAudioStatus = async (req, res) => {
  const { status, reason } = req.body || {};
  if (!['approved', 'rejected', 'pending'].includes(status)) {
    return res.status(400).json({ message: "Invalid status provided." });
  }
  const audio = await Song.review(req.params.id, req.user, status, reasonOf(reason));
  if (!audio) return res.status(404).json({ message: "Audio not found." });
  res.status(200).json({ success: true, message: `Audio has been ${status}.`, audio });
};
