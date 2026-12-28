const express = require('express');
const { sendContactEmail } = require('../controllers/contact.Controller');

const router = express.Router();

// Few messages each, so nobody can use up the emails that password resets need
const careful = require('express-rate-limit')({ windowMs: 15 * 60 * 1000, max: 5, message: { success: false, message: 'Too many messages. Please wait 15 minutes.' } });

router.post('/', careful, sendContactEmail);

module.exports = router;
