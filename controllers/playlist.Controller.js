const Playlist = require("../models/playlist.Model");
const Album = require("../models/album.Model");
const Song = require("../models/song.Model");
const { canHear, showTo } = require("../utils/access");
const { pageOf, textOf } = require("../utils/query");
const { isId } = require("../utils/ids");

const STAFF = ['admin', 'moderator'];
const SAVED = "This is a saved album. It follows the artist's album, so it cannot be changed";
const yes = (value) => value === 'true' || value === true;
const asList = (value) => (value === undefined || Array.isArray(value) ? value : [value].filter(Boolean));
const fail = (res, status, message) => res.status(status).json({ success: false, message });

/** Any unexpected problem gets the same short answer, and the details go to the server log. */
const guard = (doing, handler) => async (req, res) => {
  try {
    await handler(req, res);
  } catch (error) {
    console.error(`Error ${doing}:`, error);
    fail(res, 500, `Server error ${doing}`);
  }
};

const answerPage = (res, { items, total }, { page, limit }, playlists) => res.status(200).json({
  success: true,
  count: items.length,
  totalCount: total,
  totalPages: Math.ceil(total / limit),
  currentPage: page,
  playlists,
});

// Create a new playlist
const createPlaylist = guard('creating playlist', async (req, res) => {
  const { name, description, isPublic, isAlbum, coverUrl, originalId, audio } = req.body;
  if (!name) return fail(res, 400, "Playlist name is required");

  // Saving an album: the copy is made from the album itself, not from what the browser sent
  const source = await Playlist.sourceOf(originalId);
  if (source.sourceAlbum) {
    const album = await Album.byId(source.sourceAlbum, { full: false });
    const mayOpen = album && ((album.isPublic && album.status === 'approved') || album.owner === req.user._id || STAFF.includes(req.user.role));
    if (!mayOpen) return fail(res, 403, "This album is not available");
    const { id, isNew } = await Playlist.saveCopy(req.user._id, { name: album.name, description: album.description, cover: album.cover, ...source }, album.audio);
    return res.status(isNew ? 201 : 200).json({ success: true, playlist: await Playlist.byId(id, { full: false }) });
  }

  const playlist = await Playlist.create(req.user._id, {
    name,
    description,
    isPublic: yes(isPublic),
    isAlbum: yes(isAlbum),
    status: yes(isAlbum) ? 'pending' : 'approved',
    cover: req.file ? req.file.path.replace(/\\/g, '/') : coverUrl || undefined,
    ...source,
  }, asList(audio) || []);

  res.status(201).json({ success: true, playlist });
});

// Get all playlists for the authenticated user
const getUserPlaylists = guard('fetching playlists', async (req, res) => {
  const page = pageOf(req.query, 20);
  const found = await Playlist.byOwner(req.user._id, page);
  answerPage(res, found, page, found.items.map((p) => showTo(req.user, p)));
});

// Get all public playlists
const getPublicPlaylists = guard('fetching public playlists', async (req, res) => {
  const page = pageOf(req.query, 20);
  const found = await Playlist.public(page);
  answerPage(res, found, page, found.items.map((item) => {
    const playlist = showTo(null, item);
    playlist.cover = playlist.audio.at(-1)?.coverImageUrl || playlist.cover;
    return playlist;
  }));
});

// Get a specific playlist by ID
const getPlaylistById = guard('fetching playlist', async (req, res) => {
  if (!isId(req.params.id)) return fail(res, 400, "Invalid playlist ID");
  const playlist = await Playlist.byId(req.params.id, { owner: 'public' });
  if (!playlist) return fail(res, 404, "Playlist not found");

  // Check if user owns it or if it's public
  if (playlist.owner._id !== req.user?._id) {
    if (!playlist.isPublic) return fail(res, 403, "Not authorized to view this playlist");
    if (playlist.status !== 'approved') return fail(res, 403, "Playlist is awaiting approval");
  }
  res.status(200).json({ success: true, playlist: showTo(req.user, playlist) });
});

// Update a playlist
const updatePlaylist = guard('updating playlist', async (req, res) => {
  const { id } = req.params;
  const { name, description, isPublic, audio, coverUrl } = req.body;
  if (!isId(id)) return fail(res, 400, "Invalid playlist ID");
  const playlist = await Playlist.byId(id, { full: false });
  if (!playlist) return fail(res, 404, "Playlist not found");

  // Admins and moderators can edit any playlist
  const isStaff = STAFF.includes(req.user.role);
  if (playlist.owner !== req.user._id && !isStaff) return fail(res, 403, "Not authorized to update this playlist");
  if (playlist.isSavedAlbum) return fail(res, 400, SAVED);

  await Playlist.update(id, {
    name: name || undefined,
    description: textOf(description),
    isPublic: isPublic === undefined ? undefined : yes(isPublic),
    cover: req.file ? req.file.path.replace(/\\/g, '/') : coverUrl || undefined,
    status: playlist.isAlbum && !isStaff ? 'pending' : undefined, // an artist's edit is reviewed again
  }, asList(audio));

  res.status(200).json({ success: true, playlist: showTo(req.user, await Playlist.byId(id)) });
});

// Delete a playlist
const deletePlaylist = guard('deleting playlist', async (req, res) => {
  const { id } = req.params;
  if (!isId(id)) return fail(res, 400, "Invalid playlist ID");
  const playlist = await Playlist.byId(id, { full: false });
  if (!playlist) return fail(res, 404, "Playlist not found");
  if (playlist.owner !== req.user._id) return fail(res, 403, "Not authorized to delete this playlist");

  await Playlist.remove(id);
  res.status(200).json({ success: true, message: "Playlist deleted successfully" });
});

// Add a song to a playlist
const addSongToPlaylist = guard('adding song to playlist', async (req, res) => {
  const { id } = req.params;
  const { songId } = req.body;
  if (!isId(id) || !isId(songId)) return fail(res, 400, "Invalid playlist or song ID");
  const playlist = await Playlist.byId(id, { full: false });
  if (!playlist) return fail(res, 404, "Playlist not found");
  if (playlist.owner !== req.user._id) return fail(res, 403, "Not authorized to modify this playlist");
  if (playlist.isSavedAlbum) return fail(res, 400, SAVED);

  const song = await Song.byId(songId);
  if (!canHear(song, req.user)) return fail(res, 404, "Song not found");
  if (!await Playlist.addSong(id, song)) return fail(res, 400, "Song is already in the playlist");

  res.status(200).json({ success: true, playlist: showTo(req.user, await Playlist.byId(id)) });
});

// Remove a song from a playlist
const removeSongFromPlaylist = guard('removing song from playlist', async (req, res) => {
  const { id, songId } = req.params;
  if (!isId(id) || !isId(songId)) return fail(res, 400, "Invalid playlist or song ID");
  const playlist = await Playlist.byId(id, { full: false });
  if (!playlist) return fail(res, 404, "Playlist not found");
  if (playlist.owner !== req.user._id && !STAFF.includes(req.user.role)) return fail(res, 403, "Not authorized to modify this playlist");
  if (playlist.isSavedAlbum) return fail(res, 400, SAVED);

  await Playlist.removeSong(id, songId);
  res.status(200).json({ success: true, playlist: showTo(req.user, await Playlist.byId(id)) });
});

// Clone a playlist
const clonePlaylist = guard('cloning playlist', async (req, res) => {
  const { id } = req.params;
  if (!isId(id)) return fail(res, 400, "Invalid playlist ID");
  const original = await Playlist.byId(id, { full: false });
  if (!original) return fail(res, 404, "Playlist not found");
  if (!original.isPublic && original.owner !== req.user._id) return fail(res, 403, "Not authorized to clone this playlist");

  const { name, description, cover, audio } = original;
  const copy = await Playlist.saveCopy(req.user._id, { name, description, cover, sourcePlaylist: id }, audio);
  res.status(copy.isNew ? 201 : 200).json({ success: true, playlist: showTo(req.user, await Playlist.byId(copy.id)) });
});

module.exports = {
  createPlaylist,
  getUserPlaylists,
  getPublicPlaylists,
  getPlaylistById,
  updatePlaylist,
  deletePlaylist,
  addSongToPlaylist,
  removeSongFromPlaylist,
  clonePlaylist
};
