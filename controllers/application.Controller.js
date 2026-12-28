const Application = require('../models/artistApplication.Model');
const reasonOf = require('../utils/reason');

// Express passes a failed handler to the error handler in app.js

// === Apply for Artist Role ===
exports.applyForArtist = async (req, res) => {
  const { socialLinks, portfolioLinks, bio: text } = req.body || {};
  const bio = String(text ?? '').trim();

  const existing = await Application.byUser(req.user._id);
  if (existing?.status === 'pending') {
    return res.status(400).json({ message: 'You already have a pending application.' });
  }
  if (req.user.role !== 'user') {
    return res.status(400).json({ message: 'You are already an artist or on the staff.' });
  }
  if (bio.length < 20) {
    return res.status(400).json({ message: 'Please write at least 20 characters about yourself.' });
  }

  const application = await Application.submit(req.user._id, { bio, socialLinks, portfolioLinks });
  res.status(201).json({ message: 'Application submitted successfully!', application });
};

// === Get User's Own Application ===
exports.getMyApplication = async (req, res) => {
  res.status(200).json({ application: await Application.byUser(req.user._id) });
};

// === Admin: Get All Pending Applications ===
exports.getPendingApplications = async (req, res) => {
  const applications = await Application.pending();
  res.status(200).json({ count: applications.length, applications });
};

// === Admin: Review Application ===
exports.reviewApplication = async (req, res) => {
  const { status, reviewNotes } = req.body || {}; // 'approved' or 'rejected'
  const notes = reasonOf(reviewNotes);

  if (!['approved', 'rejected'].includes(status)) {
    return res.status(400).json({ message: 'Invalid status. Must be approved or rejected.' });
  }

  const notification = status === 'approved' ? {
    title: 'Artist Application Approved!',
    message: 'Congratulations! Your application to become an artist has been approved. You can now access your Artist Dashboard and start uploading music.',
    type: 'success'
  } : {
    title: 'Artist Application Update',
    message: `Your application has been reviewed. Unfortunately, it was not approved at this time. Notes: ${notes || 'N/A'}`,
    type: 'warning'
  };

  const application = await Application.review(req.params.id, req.user, { status, notes, notification });
  if (!application) return res.status(404).json({ message: 'Application not found.' });
  res.status(200).json({ message: `Application ${status} successfully.`, application });
};
