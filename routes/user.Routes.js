const express = require('express');
const router = express.Router();
const userController = require('../controllers/user.Controller')
const authController = require('../controllers/auth.Controller');
const {checkAuthenticated} = require('../middlewares/auth.Middleware');
const { registerValidator, loginValidator, forgetPasswordValidator } = require('../validators/user.Validators');
const { validateRequest } = require('../middlewares/validate');
const upload = require('../middlewares/uploadProfileImg');
const { optimizeImage } = require('../middlewares/imageOptimizer');

// Few tries for the routes that check or change a password
const careful = require('express-rate-limit')({ windowMs: 15 * 60 * 1000, max: 20, message: { message: 'Too many tries. Please wait 15 minutes.' } });
router.use(['/register', '/login', '/forget-password', '/reset-password', '/change-password'], careful);

router.post('/register', upload.single('profileImg'), optimizeImage, registerValidator ,validateRequest ,authController.register);
router.post('/login', loginValidator, validateRequest, authController.login);
router.post('/forget-password', forgetPasswordValidator, validateRequest, authController.forgetPassword);
router.post('/reset-password', authController.resetPassword);
router.get('/logout', authController.logout);
router.put('/change-password', checkAuthenticated, authController.changePassword);

router.get('/profile/data', checkAuthenticated, userController.showProfile);
router.put('/profile', upload.single('profileImg'), checkAuthenticated, optimizeImage, userController.editProfile);
router.get('/profile/playback', checkAuthenticated, userController.getPlayback);
router.put('/profile/playback', checkAuthenticated, userController.syncPlayback);
// user routes
router.get('/public/:username', userController.getPublicUser);
router.get('/user/:username' , checkAuthenticated, userController.getUser);

// favorites
router.get('/favorites', checkAuthenticated, userController.getFavorites);
router.post('/favorites/:songId', checkAuthenticated, userController.toggleFavorite);

module.exports = router;