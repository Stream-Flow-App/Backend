const { body } = require('express-validator');

// The same rule everywhere a password is chosen: signing up, resetting, changing, and by an admin.
// bcrypt reads 72 bytes, so a longer one would only look stronger.
const newPassword = (field) => body(field)
  .notEmpty().withMessage('Password is required').bail()
  .isString().withMessage('Password must be a string').bail()
  .isLength({ min: 8, max: 64 }).withMessage('Password must be between 8 and 64 characters')
  .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*[!@#$%^&*(),.?":{}|<>])/)
  .withMessage('Password must contain at least one uppercase letter, one lowercase letter, and one special character');

exports.resetPasswordValidator = [newPassword('password')];
exports.changePasswordValidator = [newPassword('newPassword')];
exports.optionalPasswordValidator = [newPassword('password').optional({ values: 'falsy' })];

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