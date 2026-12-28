// Who may hear a song: everyone when it is public and approved, otherwise its owner and the staff.
const STAFF = ['admin', 'moderator'];
const idOf = (x) => String(x?._id ?? x ?? '');

const canHear = (song, user) => {
  if (!song) return false;
  if (song.status === 'approved' && !song.isPrivate && !song.isHidden) return true;
  if (!user) return false;
  return STAFF.includes(user.role) || idOf(song.uploadedBy) === idOf(user);
};

// A playlist or an album without the songs this person may not hear.
const showTo = (user, list) => {
  if (!list) return list;
  const plain = { ...list };
  plain.audio = (plain.audio || []).filter((song) => song && (song.audioUrl === undefined || canHear(song, user)));
  return plain;
};

const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Switched off by the staff, or banned for now. */
const isSuspended = (user) => !user.isActive || (!!user.bannedUntil && new Date(user.bannedUntil) > new Date());

/** Moderators have no power over admins or other moderators, nor over what those made. Admins do, and everybody manages their own. */
const mayManage = (viewer, owner) => viewer.role === 'admin' || owner._id === viewer._id || !STAFF.includes(owner.role);

module.exports = { STAFF, canHear, showTo, escapeHtml, isSuspended, mayManage };
