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
  const plain = typeof list.toObject === 'function' ? list.toObject() : { ...list };
  plain.audio = (plain.audio || []).filter((song) => song && (song.audioUrl === undefined || canHear(song, user)));
  return plain;
};

// What one person may see about another. Never tokens, addresses or devices.
const PUBLIC_PROFILE = 'name username profileImg role isActive createdAt';

const safePattern = (text) => String(text ?? '').slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

module.exports = { canHear, showTo, PUBLIC_PROFILE, safePattern, escapeHtml };
