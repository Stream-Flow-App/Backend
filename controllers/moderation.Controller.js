const Song = require('../models/song.Model');

/**
 * Get all pending audios
 * Roles: Admin, Moderator
 */
exports.getPendingAudios = async (req, res) => {
  try {
    const audios = await Song.pendingFor(req.user.role);
    res.status(200).json({ success: true, count: audios.length, audios });
  } catch (error) {
    console.error("Error fetching pending audios:", error);
    res.status(500).json({ message: "Server error fetching pending audios." });
  }
};

/**
 * Update audio status (approve/reject)
 * Roles: Admin, Moderator
 */
exports.updateAudioStatus = async (req, res) => {
  try {
    const { status } = req.body;

    if (!['approved', 'rejected', 'pending'].includes(status)) {
      return res.status(400).json({ message: "Invalid status provided." });
    }

    const audio = await Song.update(req.params.id, { status });
    if (!audio) {
      return res.status(404).json({ message: "Audio not found." });
    }

    res.status(200).json({ success: true, message: `Audio has been ${status}.`, audio });
  } catch (error) {
    console.error("Error updating audio status:", error);
    res.status(500).json({ message: "Server error updating audio status." });
  }
};
