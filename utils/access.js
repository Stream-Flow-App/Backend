// Who may hear a song: everyone when it is public and approved, otherwise its owner and the staff.
const STAFF = ['admin', 'moderator'];
const idOf = (x) => String(x?._id ?? x ?? '');

const canHear = (song, user) => {
  if (!song) return false;
  if (song.status === 'approved' && !song.isPrivate) return true;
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

module.exports = { canHear, showTo, escapeHtml, isSuspended };
