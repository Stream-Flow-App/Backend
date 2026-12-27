const User = require("../models/user.Model");
const jwt = require('jsonwebtoken');
const { uploadToCloudinary } = require('../utils/cloudinary');
const { canHear, showTo, PUBLIC_PROFILE } = require('../utils/access');

exports.getUser = async function (req, res) {
  try {
    const username = req.params.username;
    if (!username) {
      return res.status(400).json({ message: "username is required!" });
    }

    const user = await User.findOne({ username }).select(PUBLIC_PROFILE).lean();
    if (!user) {
      return res.status(404).json({ message: "User not found!" });
    }
    res.status(200).json({
      user,
      isOwner: req.user.username === username
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

exports.getPublicUser = async function (req, res) {
  try {
    const username = req.params.username;
    if (!username) return res.status(400).json({ message: "username is required!" });

    const user = await User.findOne({ username }).select('name username profileImg isActive').lean();
    if (!user || !user.isActive) return res.status(404).json({ message: "User not found!" });

    const Audio = require('../models/audio.Model');
    const audios = await Audio.find({ uploadedBy: user._id, status: 'approved', isPrivate: false })
      .sort({ createdAt: -1 })
      .populate('uploadedBy', 'name username profileImg');

    const Album = require('../models/album.Model');
    const albums = await Album.find({ owner: user._id, isPublic: true, status: 'approved' })
      .sort({ createdAt: -1 })
      .populate('owner', 'name username profileImg')
      .populate('audio');

    res.status(200).json({ user, audios, albums: albums.map((a) => showTo(null, a)) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

exports.showProfile = async function (req, res) {
  try {
    if (!req.user) {
      return res.status(401).json({ message: 'Not authenticated!' });
    }

    // Populate lastPlayback.songId and queue so frontend can resume
    const user = await User.findById(req.user._id).populate({
      path: 'lastPlayback.songId',
      select: 'title singer audioUrl coverImageUrl genre category duration uploadedBy status isPrivate',
      populate: {
        path: 'uploadedBy',
        model: 'User',
        select: 'username profileImg'
      }
    }).populate({
      path: 'lastPlayback.queue',
      select: 'title singer audioUrl coverImageUrl genre category duration uploadedBy status isPrivate'
    });

    const safeProfileImg = 
      req.user.profileImg && req.user.profileImg !== 'No Profile Picture'
      ? req.user.profileImg
      : '/assets/images/default-profile.jpg';

    // Transform lastPlayback song to match frontend expected format
    // Also normalize any absolute filesystem paths to web-relative paths
    const normalizeFilePath = (fp) => {
      if (!fp) return fp;
      if (fp.startsWith('/uploads/') || fp.startsWith('/assets/')) return fp;
      const idx = fp.indexOf('/uploads/');
      return idx !== -1 ? fp.substring(idx) : fp;
    };

    let lastPlayback = null;
    if (user.lastPlayback?.songId && typeof user.lastPlayback.songId === 'object' && canHear(user.lastPlayback.songId, user)) {
      const song = user.lastPlayback.songId;
      
      const formattedQueue = (user.lastPlayback.queue || []).map(qSong => {
        if (!qSong || typeof qSong !== 'object' || !canHear(qSong, user)) return null;
        return {
          _id: qSong._id,
          id: qSong._id,
          title: qSong.title,
          singer: qSong.singer,
          artist: qSong.singer,
          audioUrl: normalizeFilePath(qSong.audioUrl),
          coverImageUrl: normalizeFilePath(qSong.coverImageUrl),
          genre: qSong.genre,
          category: qSong.category,
          duration: qSong.duration,
          uploadedBy: qSong.uploadedBy,
          status: qSong.status,
          isPrivate: qSong.isPrivate,
        };
      }).filter(Boolean);

      lastPlayback = {
        currentTime: user.lastPlayback.currentTime || 0,
        queue: formattedQueue,
        songId: {
          _id: song._id,
          id: song._id,
          title: song.title,
          singer: song.singer,
          artist: song.singer, // alias for normalizeSong
          audioUrl: normalizeFilePath(song.audioUrl),
          coverImageUrl: normalizeFilePath(song.coverImageUrl),
          genre: song.genre,
          category: song.category,
          duration: song.duration,
          uploadedBy: song.uploadedBy,
          status: song.status,
          isPrivate: song.isPrivate,
        }
      };
    }

    res.status(200).json({
      message: 'User profile fetched successfully.',
      user: {
        name: user.name,
        username: user.username,
        phone: user.phone,
        role: user.role,
        profileImg: safeProfileImg,
        lastPlayback,
      }
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Something went wrong while fetching profile.' });
  }
};

exports.editProfile = async function (req, res) {
  const user = req.user;

  if (!user) {
    return res.status(401).json({ message: 'Not authenticated' });
  }

  if (req.body.name && req.body.name.trim()) user.name = req.body.name.trim();
  if (req.body.username && req.body.username.trim()) user.username = req.body.username.trim();
  if (req.body.phone && req.body.phone.trim()) user.phone = req.body.phone.trim();

  if (req.file) {
    try {
      const cloudUrl = await uploadToCloudinary(req.file.path, 'streamflow/profiles', 'image');
      user.profileImg = cloudUrl;
    } catch (err) {
      console.error("Cloudinary upload failed during profile edit:", err);
    }
  }

  await user.save();

  // Fetch fresh user data to return complete object
  const updatedUser = await User.findById(user._id).select('-password -sessions').lean();

  res.status(200).json({
    message: 'Profile updated!',
    user: updatedUser
  });
};

exports.syncPlayback = async function (req, res) {
  try {
    if (!req.user) {
      return res.status(401).json({ message: 'Not authenticated!' });
    }

    const { songId, currentTime, queue } = req.body;

    const updateData = {
      'lastPlayback.songId': songId || null,
      'lastPlayback.currentTime': currentTime || 0
    };
    
    if (queue && Array.isArray(queue)) {
      updateData['lastPlayback.queue'] = queue;
    }

    // Use findByIdAndUpdate to avoid pre-save hooks and just update the nested field
    await User.findByIdAndUpdate(req.user._id, {
      $set: updateData
    });

    res.status(200).json({ message: 'Playback state synced' });
  } catch (err) {
    console.error('Error syncing playback:', err);
    res.status(500).json({ message: 'Something went wrong while syncing playback state' });
  }
};

exports.toggleFavorite = async function (req, res) {
  try {
    if (!req.user) return res.status(401).json({ message: 'Not authenticated!' });
    
    const { songId } = req.params;
    if (!songId) return res.status(400).json({ message: 'songId is required' });

    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ message: 'User not found' });

    const isFavorite = user.favorites.includes(songId);
    
    if (isFavorite) {
      user.favorites.pull(songId);
    } else {
      user.favorites.push(songId);
    }
    
    await user.save();
    
    res.status(200).json({ 
      message: isFavorite ? 'Removed from favorites' : 'Added to favorites',
      isFavorite: !isFavorite 
    });
  } catch (err) {
    console.error('Error toggling favorite:', err);
    res.status(500).json({ message: 'Internal server error' });
  }
};

exports.getFavorites = async function (req, res) {
  try {
    if (!req.user) return res.status(401).json({ message: 'Not authenticated!' });
    
    const user = await User.findById(req.user._id).populate({
      path: 'favorites',
      match: { status: 'approved', isPrivate: false }, // Only return approved public songs
      populate: {
        path: 'uploadedBy',
        select: 'name username profileImg'
      }
    });

    if (!user) return res.status(404).json({ message: 'User not found' });
    
    // Filter out nulls in case some favorites were deleted or unapproved
    const validFavorites = user.favorites.filter(song => song != null);
    
    res.status(200).json({ favorites: validFavorites });
  } catch (err) {
    console.error('Error fetching favorites:', err);
    res.status(500).json({ message: 'Internal server error' });
  }
};