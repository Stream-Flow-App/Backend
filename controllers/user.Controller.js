const User = require("../models/user.Model");
const Song = require("../models/song.Model");
const Album = require("../models/album.Model");
const { uploadToCloudinary } = require('../utils/cloudinary');
const { showTo } = require('../utils/access');
const { lastPlayback, readPlayback, savePlayback } = require('../utils/playback');
const { isTaken } = require('../config/postgres');

exports.getUser = async function (req, res) {
  try {
    const found = await User.byUsername(req.params.username);
    if (!found) {
      return res.status(404).json({ message: "User not found!" });
    }
    // What one person may see about another
    const { _id, name, username, profileImg, role, isActive, createdAt } = found;
    res.status(200).json({
      user: { _id, name, username, profileImg, role, isActive, createdAt },
      isOwner: req.user._id === _id
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

exports.getPublicUser = async function (req, res) {
  try {
    const found = await User.byUsername(req.params.username);
    if (!found || !found.isActive) return res.status(404).json({ message: "User not found!" });

    const [audios, albums] = await Promise.all([Song.publicByOwner(found._id), Album.publicByOwner(found._id)]);
    const { _id, name, username, profileImg, isActive } = found;
    res.status(200).json({ user: { _id, name, username, profileImg, isActive }, audios, albums: albums.map((a) => showTo(null, a)) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

exports.showProfile = async function (req, res) {
  try {
    const { _id: id, name, username, phone, role, profileImg } = req.user;
    res.status(200).json({
      message: 'User profile fetched successfully.',
      user: {
        id, // the website compares it with the owner of a playlist or an album
        name,
        username,
        phone,
        role,
        profileImg: profileImg && profileImg !== 'No Profile Picture' ? profileImg : '/assets/images/default-profile.jpg',
        lastPlayback: await lastPlayback(req.user), // so the player can resume
      }
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Something went wrong while fetching profile.' });
  }
};

exports.editProfile = async function (req, res) {
  const text = (value) => (typeof value === 'string' && value.trim()) || undefined;
  // Emptied means no number. Pages opened before this change send the old words for it.
  const phoneOf = (value) => (typeof value !== 'string' ? undefined : value.trim().replace(/^No Phone Number$/, '') || null);
  const changes = { name: text(req.body.name), username: text(req.body.username), phone: phoneOf(req.body.phone) };

  // An older name that breaks these limits may stay, but not be replaced by another one that does
  if (changes.name && changes.name !== req.user.name && (changes.name.length < 2 || changes.name.length > 50)) {
    return res.status(400).json({ message: 'Name must be between 2 and 50 characters' });
  }
  if (changes.username && changes.username.toLowerCase() !== req.user.username && (changes.username.length < 2 || changes.username.length > 20)) {
    return res.status(400).json({ message: 'Username must be between 2 and 20 characters' });
  }

  if (req.file) {
    try {
      changes.profileImg = await uploadToCloudinary(req.file.path, 'streamflow/profiles', 'image');
    } catch (err) {
      console.error("Cloudinary upload failed during profile edit:", err);
    }
  }

  try {
    const user = await User.update(req.user._id, changes);
    res.status(200).json({ message: 'Profile updated!', user });
  } catch (err) {
    if (isTaken(err)) return res.status(400).json({ message: 'Username already in use!' });
    throw err;
  }
};

exports.getPlayback = async function (req, res) {
  try {
    res.status(200).json(await readPlayback(req.user));
  } catch (err) {
    console.error('Error reading playback:', err);
    res.status(500).json({ message: 'Something went wrong while reading playback state' });
  }
};

exports.syncPlayback = async function (req, res) {
  try {
    const version = await savePlayback(req.user._id, req.body || {});
    if (version === null) {
      return res.status(409).json({ message: 'Another device saved after this one', ...await readPlayback(req.user) });
    }
    res.status(200).json({ message: 'Playback state synced', version });
  } catch (err) {
    console.error('Error syncing playback:', err);
    res.status(500).json({ message: 'Something went wrong while syncing playback state' });
  }
};

exports.toggleFavorite = async function (req, res) {
  try {
    const isFavorite = await Song.toggleFavorite(req.user._id, req.params.songId);
    if (isFavorite === null) return res.status(404).json({ message: 'Song not found' });

    res.status(200).json({
      message: isFavorite ? 'Added to favorites' : 'Removed from favorites',
      isFavorite
    });
  } catch (err) {
    console.error('Error toggling favorite:', err);
    res.status(500).json({ message: 'Internal server error' });
  }
};

exports.getFavorites = async function (req, res) {
  try {
    res.status(200).json({ favorites: await Song.favorites(req.user._id) });
  } catch (err) {
    console.error('Error fetching favorites:', err);
    res.status(500).json({ message: 'Internal server error' });
  }
};
