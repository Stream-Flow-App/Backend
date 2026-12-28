const jwt = require('../utils/jwt');
const User = require('../models/user.Model');
const Session = require('../models/session.Model');
const cookie = require('../utils/cookie');
const { isSuspended } = require('../utils/access');

/** Who is asking, and from which session. When the hour of the access token is over, the refresh cookie gives a new one. */
const whoIs = async (req, res) => {
  const header = req.headers.authorization;
  const bearer = header?.startsWith('Bearer ') ? header.slice(7) : null;

  const payload = jwt.readAccessToken(bearer || req.cookies?.accessToken);
  if (payload) {
    const user = await User.bySession(payload.id, payload.session);
    if (user && jwt.isCurrent(payload, user)) return { user, sessionId: payload.session };
  }

  const session = !bearer && req.cookies?.refreshToken && await Session.renew(req.cookies.refreshToken);
  if (!session) return null;
  const user = await User.byId(session.userId);
  if (!user) return null;
  if (!isSuspended(user)) {
    cookie.setAccessToken(res, jwt.generateAccessToken(user, session.id), session.remember);
    cookie.setRefreshToken(res, req.cookies.refreshToken, session.remember);
  }
  return { user, sessionId: session.id };
};

const letIn = (req, found) => {
  req.user = found?.user || null;
  req.sessionId = found?.sessionId;
  req.isAuthenticated = !!found;
};

exports.checkAuthenticated = async (req, res, next) => {
  try {
    const found = await whoIs(req, res);
    if (!found) return res.status(401).json({ message: 'Not authenticated!' });
    if (isSuspended(found.user)) return res.status(403).json({ message: 'Your account has been suspended.' });
    letIn(req, found);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'Something went wrong in auth check!' });
  }
  next();
};

/** For pages that visitors may also see. */
exports.checkOptionalAuthenticated = async (req, res, next) => {
  let found = null;
  try {
    found = await whoIs(req, res);
  } catch (err) {
    console.error(err);
  }
  letIn(req, found && !isSuspended(found.user) ? found : null);
  next();
};

exports.authorizeRoles = (...roles) => {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res
        .status(403)
        .json({ message: "Forbidden! Insufficient permissions." });
    }
    next();
  };
};
