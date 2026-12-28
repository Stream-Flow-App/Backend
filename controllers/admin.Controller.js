const User = require("../models/user.Model");
const hash = require("../utils/hash");
const { pageOf } = require("../utils/query");
const { isTaken } = require("../config/postgres");

const STAFF = ['admin', 'moderator'];
/** Moderators have no power over admins or other moderators. */
const outOfReach = (viewer, target) => viewer.role === 'moderator' && STAFF.includes(target.role);

exports.getUsers = async function (req, res) {
  try {
    const { search = '', userType = 'users' } = req.query;
    const { page, limit, skip } = pageOf(req.query, 10);

    let roles = ['user'];
    if (userType === 'artists') roles = ['artist'];
    // Moderators cannot see admins
    if (userType === 'mods') roles = req.user.role === 'moderator' ? ['moderator'] : STAFF;

    const { users, total } = await User.list({ roles, search, except: req.user._id, limit, skip });
    res.status(200).json({
      users,
      totalPages: Math.ceil(total / limit),
      currentPage: page,
      totalUsers: total
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to load users!" });
  }
};

exports.getUser = async function (req, res) {
  try {
    const user = await User.byUsername(req.params.username);
    if (!user) {
      return res.status(404).json({ message: "User not found!" });
    }
    res.status(200).json({ user });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

exports.createUser = async function (req, res) {
  try {
    const { name, username, email, phone, password } = req.body;

    if (!name || !email || !password || !username) {
      return res.status(400).json({ message: "Name, Username , Email, and Password are required!" });
    }

    const user = await User.create({ name, username, email, phone, password: await hash.hashPassword(password) });
    res.status(201).json({ message: "User Created Successfully!", user });
  } catch (err) {
    if (isTaken(err)) return res.status(400).json({ message: "Email or Username already in use!" });
    console.error(err);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

exports.updateUser = async function (req, res) {
  try {
    const { name, username, phone, profileImg, password, role } = req.body;

    const target = await User.byUsername(req.params.username);
    if (!target) {
      return res.status(404).json({ message: "User Not Found" });
    }

    const changes = Object.fromEntries(Object.entries({ name, username, phone, profileImg, role }).filter(([, value]) => value));
    const user = password
      ? await User.setPassword(target._id, await hash.hashPassword(password), changes) // signs out every device
      : await User.update(target._id, changes);

    res.status(200).json({ message: "User Updated Successfully", user });
  } catch (err) {
    if (isTaken(err)) return res.status(400).json({ message: "username already used!" });
    console.error(err);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

exports.deactivateUser = async function (req, res) {
  try {
    const target = await User.byUsername(req.params.username);
    if (!target) {
      return res.status(404).json({ message: "User not found!" });
    }
    if (outOfReach(req.user, target)) {
      return res.status(403).json({ message: "You cannot deactivate this user." });
    }

    await User.update(target._id, { isActive: false });
    res.status(200).json({ message: "User deactivated successfully!" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

exports.updateUserBan = async function (req, res) {
  try {
    const { durationHours } = req.body; // duration in hours, or 'forever', or null/0 to unban

    const target = await User.byUsername(req.params.username);
    if (!target) {
      return res.status(404).json({ message: "User not found!" });
    }
    if (outOfReach(req.user, target)) {
      return res.status(403).json({ message: "You cannot ban this user." });
    }

    let ban = { isActive: true, bannedUntil: null };
    if (durationHours === 'forever') {
      ban = { isActive: false, bannedUntil: new Date('2099-12-31') };
    } else if (durationHours) {
      // Still active, just temporarily suspended
      ban = { isActive: true, bannedUntil: new Date(Date.now() + parseInt(durationHours, 10) * 3600_000) };
    }

    const user = await User.update(target._id, ban);
    res.status(200).json({ message: "User ban status updated.", user });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

exports.updateUserRole = async function (req, res) {
  try {
    const { role } = req.body;

    if (!['user', 'moderator', 'admin'].includes(role)) {
      return res.status(400).json({ message: "Invalid role." });
    }

    const target = await User.byUsername(req.params.username);
    if (!target) {
      return res.status(404).json({ message: "User not found!" });
    }

    const user = await User.update(target._id, { role });
    res.status(200).json({ message: "User role updated successfully.", user });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Internal Server Error" });
  }
};
