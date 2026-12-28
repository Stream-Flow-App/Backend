const { body } = require('express-validator');
const PUBLISHED = require('../utils/publishedPasswords');

// The same rule everywhere a password is chosen: signing up, resetting, changing, and by an admin.
// bcrypt reads 72 bytes, so a longer one would only look stronger.
const newPassword = (field) => body(field)
  .notEmpty().withMessage('Password is required').bail()
  .isString().withMessage('Password must be a string').bail()
  .isLength({ min: 8, max: 64 }).withMessage('Password must be between 8 and 64 characters')
  .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*[!@#$%^&*(),.?":{}|<>])/)
  .withMessage('Password must contain at least one uppercase letter, one lowercase letter, and one special character')
  .custom((value) => !PUBLISHED.includes(value)).withMessage('This password is publicly known. Please choose another one');

exports.resetPasswordValidator = [newPassword('password')];
exports.changePasswordValidator = [newPassword('newPassword')];

// What an admin types about somebody else
const name = () => body('name').isString().withMessage('Name must be a string').bail().trim().isLength({ min: 2, max: 50 }).withMessage('Name must be between 2 and 50 characters');
const username = () => body('username').isString().withMessage('Username must be a string').bail().trim().isLength({ min: 2, max: 20 }).withMessage('Username must be between 2 and 20 characters');
const phone = () => body('phone').optional({ values: 'null' }).isString().withMessage('Phone must be a string').bail().trim().isLength({ max: 30 }).withMessage('Phone must be at most 30 characters');
exports.adminCreateValidator = [
  name(), username(),
  body('email').isString().withMessage('Email is required').bail().trim().isEmail().withMessage('Email must be a valid email'),
  newPassword('password'), phone(),
  body('role').optional().isIn(['user', 'artist', 'moderator', 'admin']).withMessage('Invalid role.'),
];
exports.adminUpdateValidator = [
  name().optional({ values: 'falsy' }), username().optional({ values: 'falsy' }), phone(),
  newPassword('password').optional({ values: 'falsy' }),
  body('profileImg').optional({ values: 'falsy' }).isURL({ protocols: ['http', 'https'], require_protocol: true }).withMessage('Picture must be a link'),
];

exports.registerValidator = [
  body('username')
    .notEmpty().withMessage('Username is required')
    .isString().withMessage('Username must be a string')
    .isLength({ min: 2, max: 20 }).withMessage('Username must be between 2 and 20 characters'),

  body('email')
    .trim()
    .notEmpty().withMessage('Email is required')
    .isEmail().withMessage('Email must be a valid email'),

  newPassword('password')
];

exports.loginValidator = [
  body('email')
    .notEmpty().withMessage('Email is required')
    .isEmail().withMessage('Email must be a valid email'),

  body('password')
    .notEmpty().withMessage('Password is required')
    .isString().withMessage('Password must be a string')
];

exports.forgetPasswordValidator = [
  body('email')
    .notEmpty().withMessage('Email is required')
    .isEmail().withMessage('Email must be a valid email')
];