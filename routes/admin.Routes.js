const express = require('express');
const router = express.Router();
const admin = require('../controllers/admin.Controller');
const audio = require('../controllers/audio.Controller');
const album = require('../controllers/album.Controller');
const moderation = require('../controllers/moderation.Controller');
const { checkAuthenticated, authorizeRoles } = require('../middlewares/auth.Middleware');
const { adminCreateValidator, adminUpdateValidator } = require('../validators/user.Validators');
const { validateRequest } = require('../middlewares/validate');

const forStaff = [checkAuthenticated, authorizeRoles('admin', 'moderator')];
const forAdmins = [checkAuthenticated, authorizeRoles('admin')];

// overview
router.get('/admin/stats', forStaff, admin.getStats);
router.get('/admin/actions', forAdmins, admin.getActions);

// people
router.post('/admin/user', forAdmins, adminCreateValidator, validateRequest, admin.createUser);
router.get('/admin/users', forStaff, admin.getUsers);
router.get('/admin/users/:username', forStaff, admin.getUser);
router.put('/admin/users/:username', forAdmins, adminUpdateValidator, validateRequest, admin.updateUser);
router.delete('/admin/users/:username', forStaff, admin.deactivateUser);
router.put('/admin/users/:username/ban', forStaff, admin.updateUserBan);
router.put('/admin/users/:username/role', forAdmins, admin.updateUserRole);

// songs
router.get('/admin/audios', forStaff, audio.getAdminAllAudios);
router.delete('/admin/audios/:id', forStaff, audio.adminDeleteAudio);
router.get('/moderation/audios/pending', forStaff, moderation.getPendingAudios);
router.put('/moderation/audios/:id/status', forStaff, moderation.updateAudioStatus);

// albums
router.get('/admin/albums/pending', forStaff, album.getPendingAlbums);
router.patch('/admin/album/:id/approve', forStaff, album.approveAlbum);
router.patch('/admin/album/:id/reject', forStaff, album.rejectAlbum);

module.exports = router;
