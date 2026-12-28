const Album = require("../models/album.Model");
const Song = require("../models/song.Model");
const User = require("../models/user.Model");
const StaffAction = require("../models/staffAction.Model");
const { db } = require("../config/postgres");
const { STAFF, canHear, showTo, mayManage } = require("../utils/access");
const { uploadToCloudinary } = require('../utils/cloudinary');
const { pageOf, textOf } = require("../utils/query");
const { isId } = require("../utils/ids");
const reasonOf = require("../utils/reason");

/** The staff may change what others made, except that moderators leave admins and other moderators alone. */
const mayEdit = async (user, list) => list.owner === user._id || (STAFF.includes(user.role) && mayManage(user, await User.byId(list.owner)));
/** Writes down that somebody of the staff changed what another person made. */
const noteEdit = (user, list, type) => (list.owner === user._id ? null : StaffAction.record(db, user, `edit_${type}`, { type, _id: list._id, name: list.name }));
/** An artist's edit is reviewed before others see it. */
const editing = (user, album) => ({ isOwner: album.owner === user._id, needsReview: !STAFF.includes(user.role) });
/** The album as this person edits it: its artist sees the edit that waits for review. */
const afterEdit = async (user, id) => {
  const album = await Album.byId(id);
  return showTo(user, album.owner === user._id ? (await Album.withDrafts([album]))[0] : album);
};
const yes = (value) => value === 'true' || value === true;
const asList = (value) => (value === undefined || Array.isArray(value) ? value : [value].filter(Boolean));
const fail = (res, status, message) => res.status(status).json({ success: false, message });

/** Any unexpected problem gets the same short answer, and the details go to the server log. */
const guard = (doing, handler) => async (req, res) => {
  try {
    await handler(req, res);
  } catch (error) {
    if (error.isRefusal) return fail(res, error.status, error.message);
    console.error(`Error ${doing}:`, error);
    fail(res, 500, `Server error ${doing}`);
  }
};

/** The uploaded cover, or the link that was sent, or nothing. */
const coverOf = async (req) => {
  if (!req.file) return req.body.coverUrl || undefined;
  try {
    return await uploadToCloudinary(req.file.path, 'streamflow/covers', 'image');
  } catch (uploadError) {
    console.error("Cloudinary upload failed for album cover:", uploadError);
    return "/uploads/audio/" + req.file.filename; // Fallback
  }
};

// Create a new album
const createAlbum = guard('creating album', async (req, res) => {
  const { name, description, isPublic, audio } = req.body;
  if (!name) return fail(res, 400, "Album name is required");

  const album = await Album.create(req.user._id, { name, description, isPublic: yes(isPublic), status: 'pending', cover: await coverOf(req) }, asList(audio) || []);
  res.status(201).json({ success: true, album });
});

// Get all albums for the authenticated user
const getUserAlbums = guard('fetching albums', async (req, res) => {
  const items = await Album.mine(req.user._id, { owner: 'staff' });
  res.status(200).json({ success: true, albums: items.map((a) => showTo(req.user, a)) });
});

// Get all public albums
const getPublicAlbums = guard('fetching public albums', async (req, res) => {
  const { items } = await Album.public();
  const albums = items.map((item) => {
    const album = showTo(null, item);
    album.cover = album.audio.at(-1)?.coverImageUrl || album.cover;
    return album;
  });
  res.status(200).json({ success: true, albums });
});

// Get a specific album by ID
const getAlbumById = guard('fetching album', async (req, res) => {
  if (!isId(req.params.id)) return fail(res, 400, "Invalid album ID");
  let album = await Album.byId(req.params.id, { owner: 'public' });
  if (!album || (album.isHidden && !STAFF.includes(req.user?.role))) return fail(res, 404, "Album not found");

  // Check if user owns it or if it's public
  if (album.owner._id === req.user?._id) {
    [album] = await Album.withDrafts([album], { owner: 'public' });
  } else {
    if (!album.isPublic) return fail(res, 403, "Not authorized to view this album");
    if (album.status !== 'approved') return fail(res, 403, "Album is awaiting approval");
  }
  res.status(200).json({ success: true, album: showTo(req.user, album) });
});

// Update an album. While it is public, an artist's edit waits for review and listeners keep the album as it is
const updateAlbum = guard('updating album', async (req, res) => {
  const { id } = req.params;
  const { name, description, isPublic, audio } = req.body;
  if (!isId(id)) return fail(res, 400, "Invalid album ID");
  const album = await Album.byId(id, { full: false });
  if (!album) return fail(res, 404, "Album not found");

  // Admins and moderators can edit any album
  if (!await mayEdit(req.user, album)) return fail(res, 403, "Not authorized to update this album");

  const songs = asList(audio)?.filter(isId);
  await Album.update(id, {
    name: name || undefined,
    description: textOf(description),
    isPublic: isPublic === undefined ? undefined : yes(isPublic),
    cover: await coverOf(req),
  }, songs?.length ? songs : undefined, editing(req.user, album));
  await noteEdit(req.user, album, 'album');

  res.status(200).json({ success: true, album: await afterEdit(req.user, id) });
});

// Delete an album
const deleteAlbum = guard('deleting album', async (req, res) => {
  const { id } = req.params;
  if (!isId(id)) return fail(res, 400, "Invalid album ID");
  const album = await Album.byId(id, { full: false });
  if (!album) return fail(res, 404, "Album not found");
  if (album.owner !== req.user._id) return fail(res, 403, "Not authorized to delete this album");

  await Album.remove(id);
  res.status(200).json({ success: true, message: "Album deleted successfully" });
});

// Add a song to an album
const addSongToAlbum = guard('adding song to album', async (req, res) => {
  const { id } = req.params;
  const { songId } = req.body;
  if (!isId(id) || !isId(songId)) return fail(res, 400, "Invalid album or song ID");
  const album = await Album.byId(id, { full: false });
  if (!album) return fail(res, 404, "Album not found");
  if (album.owner !== req.user._id) return fail(res, 403, "Not authorized to modify this album");

  const song = await Song.byId(songId);
  if (!canHear(song, req.user)) return fail(res, 404, "Song not found");
  if (!await Album.addSong(id, song, editing(req.user, album))) return fail(res, 400, "Song is already in the album");

  res.status(200).json({ success: true, album: await afterEdit(req.user, id) });
});

// Remove a song from an album
const removeSongFromAlbum = guard('removing song from album', async (req, res) => {
  const { id, songId } = req.params;
  if (!isId(id) || !isId(songId)) return fail(res, 400, "Invalid album or song ID");
  const album = await Album.byId(id, { full: false });
  if (!album) return fail(res, 404, "Album not found");
  if (!await mayEdit(req.user, album)) return fail(res, 403, "Not authorized to modify this album");

  await Album.removeSong(id, songId, editing(req.user, album));
  await noteEdit(req.user, album, 'album');
  res.status(200).json({ success: true, album: await afterEdit(req.user, id) });
});

// === Admin Get Pending Albums ===
const getPendingAlbums = guard('fetching pending albums', async (req, res) => {
  const { page, limit, skip } = pageOf(req.query, 50);
  const { items: albums, total } = await Album.pendingFor(req.user, { limit, skip });
  res.json({ success: true, count: albums.length, totalCount: total, totalPages: Math.ceil(total / limit), currentPage: page, albums });
});

const review = (status, doing) => guard(`${doing} album`, async (req, res) => {
  const { id } = req.params;
  if (!isId(id) || !await Album.review(id, req.user, status, reasonOf(req.body?.reason))) return fail(res, 404, 'Album not found.');
  res.json({ success: true, message: `Album ${status} successfully.`, album: await Album.byId(id, { full: false }) });
});
const approveAlbum = review('approved', 'approving');
const rejectAlbum = review('rejected', 'rejecting');

module.exports = {
  createAlbum,
  getUserAlbums,
  getPublicAlbums,
  getAlbumById,
  updateAlbum,
  deleteAlbum,
  addSongToAlbum,
  removeSongFromAlbum,
  getPendingAlbums,
  approveAlbum,
  rejectAlbum
};
