const HOUR = 60 * 60 * 1000;

const options = () => {
  const isProduction = process.env.NODE_ENV === 'production';
  // The website is on another domain, so the browser only sends these with "none"
  return { httpOnly: true, secure: isProduction, sameSite: isProduction ? 'none' : 'lax', path: '/' };
};

/** Without `remember` the browser forgets both when it closes. */
exports.setAccessToken = (res, token, remember) => res.cookie('accessToken', token, { ...options(), maxAge: remember ? HOUR : undefined });
exports.setRefreshToken = (res, token, remember) => res.cookie('refreshToken', token, { ...options(), maxAge: remember ? 7 * 24 * HOUR : undefined });

exports.clearAuthCookies = (res) => {
  res.clearCookie('accessToken', options());
  res.clearCookie('refreshToken', options());
};
