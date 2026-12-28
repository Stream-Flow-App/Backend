const jwt = require('jsonwebtoken');

exports.generateRefreshToken = function (user) {
  return generateToken(user, process.env.REFRESH_SECRET, '7d');
}

exports.generateAccessToken = function (user) {
  return generateToken(user, process.env.ACCESS_SECRET, '1h');
}

// The current password is part of the key, so a reset link works once: using it changes the key.
exports.generateResetToken = function (user) {
  return jwt.sign({ id: user._id }, process.env.RESET_SECRET + user.password, { expiresIn: '10m' });
}

exports.verifyResetToken = (token, user) => jwt.verify(token, process.env.RESET_SECRET + user.password);
// Tokens made before versions existed count as version 0, so nobody is signed out by the update itself.
exports.isCurrent = (payload, user) => (payload.version || 0) === (user.tokenVersion || 0);
exports.decode = (token) => jwt.decode(token);

exports.verifyToken = function (token , type) {
  if (type === 'access') {
    return jwt.verify(token, process.env.ACCESS_SECRET);
  } else if (type === 'refresh') {
    return jwt.verify(token, process.env.REFRESH_SECRET);
  } else {
    throw new Error('Invalid token type');
  }
};

exports.checkExpiry = function (token) {
  const payload = jwt.decode(token);
  const now = Math.floor(Date.now() / 1000); // ✅ add this
  return payload.exp < now;
};

function generateToken(user, secret, period) {
  const token = jwt.sign(
    {
      id: user._id,
      username: user.username,
      version: user.tokenVersion || 0,
    },
    secret,
    {
      expiresIn: period,
    }
  );
  return token;
}