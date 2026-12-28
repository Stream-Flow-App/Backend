const jwt = require('jsonwebtoken');

/** Opens the account for an hour, as long as its session has not ended. */
exports.generateAccessToken = (user, session) => jwt.sign(
  { id: user._id, username: user.username, version: user.tokenVersion || 0, session },
  process.env.ACCESS_SECRET,
  { expiresIn: '1h' },
);

/** What the token says, or null when it is missing, forged or expired. */
exports.readAccessToken = (token) => {
  try {
    return jwt.verify(token, process.env.ACCESS_SECRET);
  } catch {
    return null;
  }
};

// Tokens made before versions existed count as version 0, so nobody is signed out by the update itself.
exports.isCurrent = (payload, user) => (payload.version || 0) === (user.tokenVersion || 0);

// The current password is part of the key, so a reset link works once: using it changes the key.
exports.generateResetToken = (user) => jwt.sign({ id: user._id }, process.env.RESET_SECRET + user.password, { expiresIn: '10m' });
exports.verifyResetToken = (token, user) => jwt.verify(token, process.env.RESET_SECRET + user.password);
exports.decode = (token) => jwt.decode(token);
