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
  artists: song.artists,
  artist: song.singer, // the name the player uses
  audioUrl: webPath(song.audioUrl),
  coverImageUrl: webPath(song.coverImageUrl),
  genre: song.genre,
  genres: song.genres,
  category: song.category,
  duration: song.duration,
  uploadedBy: song.uploadedBy,
  status: song.status,
  isPrivate: song.isPrivate,
});

const idsOf = (list) => list.map((s) => String(s?._id ?? s)).filter(isId).slice(0, 1000);

/** What a stored state means for this person, without songs they may no longer hear. Null when there is nothing to resume. */
const toResume = async (state, user) => {
  if (!isId(state?.songId)) return null;
  const songs = new Map((await Song.byIds([...new Set([state.songId, ...state.queue])])).filter((s) => canHear(s, user)).map((s) => [s._id, s]));
  const song = songs.get(state.songId);
  if (!song) return null;
  const owner = await User.byId(song.uploadedBy);
  return {
    currentTime: state.currentTime || 0,
    queue: state.queue.map((id) => songs.get(id)).filter(Boolean).map(forPlayer),
    isShuffled: !!state.isShuffled,
    originalQueue: (state.originalQueue || []).filter((id) => songs.has(id)),
    version: state.version || 0,
    songId: forPlayer({ ...song, uploadedBy: { _id: owner._id, username: owner.username, profileImg: owner.profileImg } }),
  };
};

/** The latest saved state, and which save it is. */
const readPlayback = async (user) => {
  const state = await PlayerState.findById(user._id).lean();
  return { version: state?.version || 0, savedBy: state?.savedBy || null, lastPlayback: await toResume(state, user) };
};
exports.readPlayback = readPlayback;

exports.lastPlayback = async (user) => {
  try {
    return (await readPlayback(user)).lastPlayback;
  } catch (err) {
    // Signing in must work even when the player's memory does not
    console.error('Could not read the last playback:', err.message);
    return null;
  }
};

/**
 * Saves where the player is and returns the number of this save.
 * With `version`, the number of the save the tab started from, it returns null when somebody else saved after that.
 */
exports.savePlayback = async (userId, { songId, currentTime, queue, isShuffled, originalQueue, version, tab }) => {
  const savedBy = typeof tab === 'string' ? tab.slice(0, 64) : null;
  const update = {
    $set: {
      songId: isId(songId) ? songId : null,
      currentTime: Math.max(0, Number(currentTime) || 0),
      isShuffled: isShuffled === true,
      originalQueue: Array.isArray(originalQueue) ? idsOf(originalQueue) : [],
      savedBy,
      ...(Array.isArray(queue) && { queue: idsOf(queue) }),
    },
    $inc: { version: 1 },
  };
  const options = { upsert: true, returnDocument: 'after', lean: true };
  if (!Number.isInteger(version)) return (await PlayerState.findOneAndUpdate({ _id: userId }, update, options)).version;

  const current = [{ version: version === 0 ? { $in: [0, null] } : version }];
  if (savedBy) current.push({ savedBy });
  try {
    return (await PlayerState.findOneAndUpdate({ _id: userId, $or: current }, update, options)).version;
  } catch (err) {
    if (err.code === 11000) return null; // the state exists, but it is not the one this tab knows
    throw err;
  }
};
