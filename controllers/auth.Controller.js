const hash = require("../utils/hash");
const User = require("../models/user.Model");
const Session = require("../models/session.Model");
const jwt = require('../utils/jwt');
const { sendEmail } = require("../utils/sendEmail");
const cookieHelper = require('../utils/cookie');
const { uploadToCloudinary } = require('../utils/cloudinary');
const { escapeHtml, isSuspended } = require('../utils/access');
const signIn = require('../utils/signIn');
const { lastPlayback } = require('../utils/playback');
const { isTaken } = require('../config/postgres');

// Constants
const HTTP_STATUS = {
  OK: 200,
  CREATED: 201,
  BAD_REQUEST: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INTERNAL_SERVER_ERROR: 500
};

const MESSAGES = {
  ALL_FIELDS_REQUIRED: "All fields are required!",
  EMAIL_IN_USE: "Email already in use!",
  USERNAME_IN_USE: "Username already in use!",
  USER_CREATED: "User Created Successfully!",
  LOGGED_IN_SUCCESS: "Logged In successfully.",
  INVALID_CREDENTIALS: "Email and password are required!",
  WRONG_CREDENTIALS: "Wrong email or password!",
  ACCOUNT_DEACTIVATED: "Account is deactivated!",
  ACCOUNT_SUSPENDED: "Your account has been suspended.",
  INVALID_EMAIL: "Invalid Email",
  RESET_LINK_SENT: "If this email has an account, a reset link is on its way.",
  TOKEN_PASSWORD_REQUIRED: "Token and new password are required!",
  PASSWORD_SAME: "New password must be different from the old password!",
  PASSWORD_RESET_SUCCESS: "Password reset successfully!",
  INVALID_TOKEN: "Invalid or expired token!",
  LOGGED_OUT: "Logged out successfully.",
  LOGOUT_ERROR: "Something went wrong while logging out.",
  INTERNAL_ERROR: "Internal Server Error"
};

/**
 * Helper function to create standardized API responses
 */
const createResponse = (message, result = 1, metadata = {}, data = {}) => ({
  message,
  result,
  metadata,
  data
});

/**
 * Helper function to handle errors consistently
 */
const handleError = (res, statusCode, message, error = null) => {
  if (error) {
    console.error(`Error: ${message}`, error);
  }
  return res.status(statusCode).json({ message });
};

/**
 * Helper function to normalize email
 */
const normalizeEmail = (email) => email?.toLowerCase().trim();

/**
 * Helper function to create user data object for responses
 */
const createUserData = async (user) => ({
  id: user._id,
  name: user.name,
  username: user.username,
  email: user.email,
  role: user.role,
  profileImg: user.profileImg,
  createdAt: user.createdAt,
  lastPlayback: await lastPlayback(user)
});

// Checked when the email has no account, so that answer takes as long as a wrong password
const noAccount = hash.hashPassword(require('node:crypto').randomBytes(16).toString('hex'));

/**
 * Register a new user
 */
exports.register = async (req, res) => {
  try {
    const { username, email, password } = req.body;

    // Input validation
    if (!username?.trim() || !email?.trim() || !password?.trim()) {
      return handleError(res, HTTP_STATUS.BAD_REQUEST, MESSAGES.ALL_FIELDS_REQUIRED);
    }

    const normalizedEmail = normalizeEmail(email);
    const trimmedUsername = username.trim();

    // Check for existing email
    const existingEmail = await User.byEmail(normalizedEmail);
    if (existingEmail) {
      return handleError(res, HTTP_STATUS.BAD_REQUEST, MESSAGES.EMAIL_IN_USE);
    }

    // Check for existing username
    const existingUsername = await User.byUsername(trimmedUsername);
    if (existingUsername) {
      return handleError(res, HTTP_STATUS.BAD_REQUEST, MESSAGES.USERNAME_IN_USE);
    }

    // Hash password
    const hashedPassword = await hash.hashPassword(password);

    // Handle profile image if provided
    let profileImg;
    if (req.file) {
      try {
        profileImg = await uploadToCloudinary(req.file.path, 'streamflow/profiles', 'image');
      } catch (err) {
        console.error("Cloudinary upload failed during registration:", err);
      }
    }

    // A name proves nothing, so songs and the artist role are only given by the staff.
    const newUser = await User.create({ name: trimmedUsername, username: trimmedUsername, email: normalizedEmail, password: hashedPassword, profileImg });

    const accessToken = await signIn(req, res, newUser, true);

    return res.status(HTTP_STATUS.CREATED).json(
      createResponse(
        MESSAGES.USER_CREATED,
        1,
        { accessToken },
        await createUserData(newUser)
      )
    );

  } catch (error) {
    // Two people can ask for the same name at the same moment
    if (isTaken(error)) {
      return handleError(res, HTTP_STATUS.BAD_REQUEST, error.constraint === 'users_email_key' ? MESSAGES.EMAIL_IN_USE : MESSAGES.USERNAME_IN_USE);
    }
    return handleError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, MESSAGES.INTERNAL_ERROR, error);
  }
};

/**
 * Login user
 */
exports.login = async (req, res) => {
  try {
    const { email, password } = req.body;
    const remember = req.body.remember === "on" || req.body.remember === true;

    // Input validation
    if (!email?.trim() || !password?.trim()) {
      return handleError(res, HTTP_STATUS.BAD_REQUEST, MESSAGES.INVALID_CREDENTIALS);
    }

    const user = await User.byEmail(email, { secrets: true });
    const matches = await hash.comparePassword(password, user ? user.password : await noAccount);
    if (!user || !matches) {
      return handleError(res, HTTP_STATUS.BAD_REQUEST, MESSAGES.WRONG_CREDENTIALS);
    }

    // Said only to somebody who knows the password
    if (!user.isActive) {
      return handleError(res, HTTP_STATUS.FORBIDDEN, MESSAGES.ACCOUNT_DEACTIVATED);
    }
    if (isSuspended(user)) {
      return handleError(res, HTTP_STATUS.FORBIDDEN, MESSAGES.ACCOUNT_SUSPENDED);
    }

    const [accessToken, data] = await Promise.all([
      signIn(req, res, user, remember),
      createUserData(user),
      User.update(user._id, { lastLogin: new Date() }),
    ]);

    return res.status(HTTP_STATUS.OK).json(
      createResponse(
        MESSAGES.LOGGED_IN_SUCCESS,
        1,
        { accessToken },
        data
      )
    );

  } catch (error) {
    return handleError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, MESSAGES.INTERNAL_ERROR, error);
  }
};

/**
 * Send password reset email
 */
exports.forgetPassword = async (req, res) => {
  try {
    const { email } = req.body;

    if (!email?.trim()) {
      return handleError(res, HTTP_STATUS.BAD_REQUEST, MESSAGES.INVALID_EMAIL);
    }

    const user = await User.byEmail(email, { secrets: true });

    // The same answer whether the account exists or not, and the link goes only to its owner's inbox
    const answer = createResponse(MESSAGES.RESET_LINK_SENT);
    if (!user || !user.email) return res.status(HTTP_STATUS.OK).json(answer);

    const resetToken = jwt.generateResetToken(user);
    const resetLink = `${process.env.BASE_URL || 'https://streamflow-online.vercel.app'}/user/reset-password?resetToken=${resetToken}`;

    // Send email
    const emailTitle = "Reset Your Password";
    const emailHtml = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h1 style="color: #333;">Hello, ${escapeHtml(user.name)}!</h1>
        <p style="font-size: 16px;">You requested to reset your password.</p>
        <div style="text-align: center; margin: 30px 0;">
          <a href="${resetLink}" 
             style="background-color: #007bff; color: white; padding: 12px 24px; 
                    text-decoration: none; border-radius: 5px; display: inline-block;">
            Reset Password
          </a>
        </div>
        <p style="color: #666; font-size: 14px;">This link will expire in 10 minutes.</p>
        <p style="color: #666; font-size: 12px;">If you didn't request this, please ignore this email.</p>
      </div>
    `;

    // Not waited for: a slower answer would say that the account exists
    sendEmail(user.email, emailTitle, emailHtml).catch((err) => console.error('The reset email was not sent:', err.message));

    return res.status(HTTP_STATUS.OK).json(answer);

  } catch (error) {
    return handleError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, MESSAGES.INTERNAL_ERROR, error);
  }
};

/**
 * Reset user password - this will invalidate all sessions
 */
exports.resetPassword = async (req, res) => {
  try {
    const { password } = req.body;
    const token = req.query?.resetToken || req.body.resetToken;

    if (!token?.trim() || !password?.trim()) {
      return handleError(res, HTTP_STATUS.BAD_REQUEST, MESSAGES.TOKEN_PASSWORD_REQUIRED);
    }

    // Verify reset token
    const { id } = jwt.decode(token) || {};
    const user = id && await User.byId(id, { secrets: true });
    if (!user) {
      return handleError(res, HTTP_STATUS.BAD_REQUEST, MESSAGES.INVALID_TOKEN);
    }
    jwt.verifyResetToken(token, user);

    // Check if new password is different from current
    if (await hash.comparePassword(password, user.password)) {
      return handleError(res, HTTP_STATUS.BAD_REQUEST, MESSAGES.PASSWORD_SAME);
    }

    // Every device has to sign in again
    await User.setPassword(user._id, await hash.hashPassword(password));

    cookieHelper.clearAuthCookies(res);

    return res.status(HTTP_STATUS.OK).json({ 
      message: MESSAGES.PASSWORD_RESET_SUCCESS 
    });

  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
      return handleError(res, HTTP_STATUS.BAD_REQUEST, MESSAGES.INVALID_TOKEN);
    }
    return handleError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, MESSAGES.INTERNAL_ERROR, error);
  }
};

/**
 * Sign out this device. Its access token stops working at once.
 */
exports.logout = async (req, res) => {
  try {
    const { accessToken, refreshToken } = req.cookies || {};
    await Session.end(jwt.readAccessToken(accessToken)?.session, refreshToken);
    cookieHelper.clearAuthCookies(res);
    return res.status(HTTP_STATUS.OK).json({ message: MESSAGES.LOGGED_OUT });
  } catch (error) {
    return handleError(res, HTTP_STATUS.INTERNAL_SERVER_ERROR, MESSAGES.LOGOUT_ERROR, error);
  }
};

/**
 * The devices where this person is signed in
 */
exports.getActiveSessions = async (req, res) => {
  const sessions = await Session.active(req.user._id);
  return res.status(HTTP_STATUS.OK).json({ sessions: sessions.map((s) => ({ ...s, isCurrent: s.id === req.sessionId })) });
};

exports.logoutDevice = async (req, res) => {
  if (!await Session.remove(req.user._id, req.params.sessionId)) {
    return handleError(res, HTTP_STATUS.NOT_FOUND, 'Session not found!');
  }
  return res.status(HTTP_STATUS.OK).json({ message: 'Device signed out.' });
};

/**
 * Sign out everywhere except here
 */
exports.logoutOtherDevices = async (req, res) => {
  const count = await Session.removeOthers(req.user._id, req.sessionId);
  return res.status(HTTP_STATUS.OK).json({ message: 'All other devices were signed out.', count });
};

/**
 * Change Password (for logged-in users)
 */
exports.changePassword = async (req, res) => {
  try {
    const { oldPassword, newPassword } = req.body;
    
    if (!oldPassword || !newPassword) {
      return res.status(400).json({ message: "Both old and new passwords are required." });
    }

    // checkAuthenticated leaves the password out, so it is read again here
    const user = req.user && await User.byId(req.user._id, { secrets: true });
    if (!user) {
      return res.status(401).json({ message: "Not authenticated!" });
    }

    // Verify old password
    const isMatch = await hash.comparePassword(oldPassword, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: "Incorrect current password." });
    }

    // Other devices have to log in again. This one gets a new token and stays signed in.
    const remember = await Session.isRemembered(req.sessionId);
    const updated = await User.setPassword(user._id, await hash.hashPassword(newPassword));
    await signIn(req, res, updated, remember);

    return res.status(200).json({ message: "Password changed successfully." });
  } catch (error) {
    console.error("Change password error:", error);
    return res.status(500).json({ message: "Internal Server Error" });
  }
};
