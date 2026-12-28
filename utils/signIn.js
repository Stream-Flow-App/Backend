const Session = require('../models/session.Model');
const cookie = require('./cookie');
const jwt = require('./jwt');

const first = (text, names) => names.find(([pattern]) => pattern.test(text))?.[1] || 'Unknown';

/** What to call this device in the list of signed-in devices. The order matters: Edge also says Chrome, and Android also says Linux. */
const deviceOf = (req) => {
  const agent = req.headers['user-agent'] || '';
  return {
    device: /iPad|Tablet/.test(agent) || (/Android/.test(agent) && !/Mobile/.test(agent)) ? 'Tablet' : /Mobi|Android|iPhone/.test(agent) ? 'Mobile' : 'Desktop',
    os: first(agent, [[/iPhone|iPad/, 'iOS'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Mac/, 'macOS'], [/Linux/, 'Linux']]),
    browser: first(agent, [[/Edg/, 'Edge'], [/OPR\//, 'Opera'], [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']]),
    ip: req.ip || '',
  };
};

/** Starts a session on this device, in place of the one it had, and returns the access token. */
module.exports = async function signIn(req, res, user, remember) {
  const session = await Session.create(user._id, { ...deviceOf(req), remember, replaces: req.cookies?.refreshToken });
  const accessToken = jwt.generateAccessToken(user, session.id);
  cookie.setAccessToken(res, accessToken, remember);
  cookie.setRefreshToken(res, session.token, remember);
  return accessToken;
};
