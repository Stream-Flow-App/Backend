const PlayerState = require('../models/playerState.Model');
const Song = require('../models/song.Model');
const User = require('../models/user.Model');
const { canHear } = require('./access');
const { isId } = require('./ids');

/** Old uploads stored a full path on the server. The website needs the part from /uploads/. */
const webPath = (file) => {
  if (!file || file.startsWith('/uploads/') || file.startsWith('/assets/')) return file;
  const at = file.indexOf('/uploads/');
  return at === -1 ? file : file.substring(at);
};

const forPlayer = (song) => ({
  _id: song._id,
  id: song._id,
  title: song.title,
  singer: song.singer,
  artist: song.singer, // the name the player uses
  audioUrl: webPath(song.audioUrl),
  coverImageUrl: webPath(song.coverImageUrl),
  genre: song.genre,
  category: song.category,
  duration: song.duration,
  uploadedBy: song.uploadedBy,
  status: song.status,
  isPrivate: song.isPrivate,
});

/** What the player should resume, without songs this person may no longer hear. Null when there is nothing. */
exports.lastPlayback = async (user) => {
  try {
    const state = await PlayerState.findById(user._id).lean();
    if (!isId(state?.songId)) return null;
    const songs = new Map((await Song.byIds([...new Set([state.songId, ...state.queue])])).filter((s) => canHear(s, user)).map((s) => [s._id, s]));
    const song = songs.get(state.songId);
    if (!song) return null;
    const owner = await User.byId(song.uploadedBy);
    return {
      currentTime: state.currentTime || 0,
      queue: state.queue.map((id) => songs.get(id)).filter(Boolean).map(forPlayer),
      songId: forPlayer({ ...song, uploadedBy: { _id: owner._id, username: owner.username, profileImg: owner.profileImg } }),
    };
  } catch (err) {
    // Signing in must work even when the player's memory does not
    console.error('Could not read the last playback:', err.message);
    return null;
  }
};

exports.savePlayback = (userId, { songId, currentTime, queue }) => PlayerState.findByIdAndUpdate(userId, {
  songId: isId(songId) ? songId : null,
  currentTime: Math.max(0, Number(currentTime) || 0),
  ...(Array.isArray(queue) && { queue: queue.map((s) => String(s?._id ?? s)).filter(isId).slice(0, 1000) }),
}, { upsert: true });
