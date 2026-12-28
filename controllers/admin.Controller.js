const User = require("../models/user.Model");
const Song = require("../models/song.Model");
const StaffAction = require("../models/staffAction.Model");
const hash = require("../utils/hash");
const refuse = require("../utils/refuse");
const { pageOf } = require("../utils/query");
const { STAFF, isSuspended, mayManage } = require("../utils/access");
const { tx, isTaken } = require("../config/postgres");

const ROLES = ['user', 'artist', 'moderator', 'admin'];
const LONGEST_BAN = 24 * 365 * 5; // hours. For longer there is 'forever'

/** Sends a refusal as it is. Anything unexpected goes to the server log. */
const guard = (handler) => async (req, res) => {
  try {
    await handler(req, res);
  } catch (err) {
    if (err.isRefusal) return res.status(err.status).json({ message: err.message });
    if (isTaken(err)) return res.status(400).json({ message: "Email or Username already in use!" });
    console.error(err);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

/** What the staff see about a person. Phone numbers are for admins. */
const card = (viewer, { tokenVersion, phone, password, ...user }) => (viewer.role === 'admin' ? { ...user, phone } : user);
const person = (user) => ({ type: 'user', _id: user._id, name: user.username });

/**
 * Changes somebody's account and writes it down, together or not at all.
 * Whoever asks must still be on the staff at that moment. With `ownToo` false nobody can do it to themselves, so there is always an admin left.
 */
const change = async (req, { ownToo = false } = {}, work) => {
  const result = await tx(async (client) => {
    const { actor, target } = await User.lockPair(client, req.user._id, req.params.username);
    if (!actor || isSuspended(actor) || actor.role !== req.user.role) throw refuse(403, "Forbidden! Insufficient permissions.");
    // Moderators do not even learn which names belong to admins
    if (!target || (actor.role === 'moderator' && target.role === 'admin')) throw refuse(404, "User not found!");
    if (!ownToo && target._id === actor._id) throw refuse(400, "You cannot do this to your own account. Ask another admin.");
    if (!mayManage(actor, target)) throw refuse(403, "You cannot manage this user.");
    return work(client, actor, target);
  });
  Song.countAgain(); // the songs of a closed account are hidden
  return result;
};

exports.getUsers = guard(async (req, res) => {
  const { search = '', userType = 'users' } = req.query;
  const { page, limit, skip } = pageOf(req.query, 10);

  let roles = ['user'];
  if (userType === 'artists') roles = ['artist'];
  // Moderators cannot see admins
  if (userType === 'mods') roles = req.user.role === 'moderator' ? ['moderator'] : STAFF;

  const { users, total } = await User.list({ roles, search, except: req.user._id, limit, skip });
  res.status(200).json({
    users: users.map((u) => card(req.user, u)),
    totalPages: Math.ceil(total / limit),
    currentPage: page,
    totalUsers: total
  });
});

exports.getUser = guard(async (req, res) => {
  const user = await User.forStaff(req.params.username);
  if (!user || (req.user.role === 'moderator' && user.role === 'admin')) throw refuse(404, "User not found!");
  res.status(200).json({ user: card(req.user, user) });
});

exports.getStats = guard(async (req, res) => {
  res.status(200).json(await User.totals());
});

exports.getActions = guard(async (req, res) => {
  const { page, limit, skip } = pageOf(req.query, 20);
  const { actions, total } = await StaffAction.latest({ limit, skip });
  res.status(200).json({ actions, totalActions: total, totalPages: Math.ceil(total / limit), currentPage: page });
});

exports.createUser = guard(async (req, res) => {
  const { name, username, email, phone, password, role } = req.body;
  const hashed = await hash.hashPassword(password);
  const user = await tx(async (client) => {
    const made = await User.create({ name, username, email, phone: phone || null, password: hashed, role }, client);
    await StaffAction.record(client, req.user, 'create_user', person(made), { role: made.role });
    return made;
  });
  res.status(201).json({ message: "User Created Successfully!", user: card(req.user, user) });
});

exports.updateUser = guard(async (req, res) => {
  const { name, username, phone, profileImg, password, role } = req.body || {};
  if (role !== undefined) throw refuse(400, "A role is changed with PUT /api/admin/users/:username/role.");

  const changes = Object.fromEntries(Object.entries({ name, username, profileImg }).filter(([, value]) => value));
  if (phone !== undefined) changes.phone = phone || null;
  const hashed = password && await hash.hashPassword(password);

  const user = await change(req, { ownToo: true }, async (client, actor, target) => {
    const updated = hashed
      ? await User.setPassword(target._id, hashed, changes, client) // signs out every device
      : await User.update(target._id, changes, client);
    await StaffAction.record(client, actor, 'edit_user', person(target), { changed: [...Object.keys(changes), ...(hashed ? ['password'] : [])] });
    return updated;
  });
  res.status(200).json({ message: "User Updated Successfully", user: card(req.user, user) });
});

/** A moderator leaves alone what an admin decided, until it is over. */
const checkDecision = (actor, target) => {
  if (actor.role !== 'admin' && target.suspendedByAdmin && isSuspended(target)) throw refuse(403, "An admin suspended this account, so only an admin can change that.");
};

exports.deactivateUser = guard(async (req, res) => {
  await change(req, {}, async (client, actor, target) => {
    checkDecision(actor, target);
    await User.update(target._id, { isActive: false, bannedUntil: null, suspendedByAdmin: actor.role === 'admin' }, client);
    await StaffAction.record(client, actor, 'deactivate_user', person(target));
  });
  res.status(200).json({ message: "User deactivated successfully!" });
});

/** 'forever', a number of hours, or 0 or null to lift the ban. */
const readDuration = (value) => {
  if (value === 'forever') return value;
  if (value === null) return 0;
  const hours = typeof value === 'number' || /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(hours) || hours < 0 || hours > LONGEST_BAN) throw refuse(400, `durationHours must be 'forever', 0 to lift the ban, or whole hours up to ${LONGEST_BAN}.`);
  return hours;
};

exports.updateUserBan = guard(async (req, res) => {
  const hours = readDuration(req.body?.durationHours);

  const user = await change(req, {}, async (client, actor, target) => {
    checkDecision(actor, target);
    const byAdmin = actor.role === 'admin';
    let ban = { isActive: true, bannedUntil: null, suspendedByAdmin: false };
    if (hours === 'forever') {
      ban = { isActive: false, bannedUntil: new Date('2099-12-31'), suspendedByAdmin: byAdmin };
    } else if (hours) {
      // A deactivated account has no end date. A short ban must not open it again by accident
      if (!target.isActive && !target.bannedUntil) throw refuse(409, "This account is deactivated. Lift that first, then ban it for a while.");
      ban = { isActive: true, bannedUntil: new Date(Date.now() + hours * 3600_000), suspendedByAdmin: byAdmin };
    }
    const updated = await User.update(target._id, ban, client);
    await StaffAction.record(client, actor, hours ? 'ban_user' : 'unban_user', person(target), hours ? { hours } : {});
    return updated;
  });
  res.status(200).json({ message: "User ban status updated.", user: card(req.user, user) });
});

exports.updateUserRole = guard(async (req, res) => {
  const { role } = req.body || {};
  if (!ROLES.includes(role)) throw refuse(400, "Invalid role.");

  const user = await change(req, {}, async (client, actor, target) => {
    if (target.role === role) return target;
    await StaffAction.record(client, actor, 'change_role', person(target), { from: target.role, to: role });
    return User.update(target._id, { role }, client);
  });
  res.status(200).json({ message: "User role updated successfully.", user: card(req.user, user) });
});
