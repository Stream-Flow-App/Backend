const Notification = require('../models/notification.Model');

// Express passes a failed handler to the error handler in app.js

// === Get User's Notifications ===
exports.getMyNotifications = async (req, res) => {
  res.status(200).json({ notifications: await Notification.latest(req.user._id) });
};

// === Mark Notification as Read ===
exports.markAsRead = async (req, res) => {
  const notification = await Notification.markRead(req.user._id, req.params.id);
  if (!notification) return res.status(404).json({ message: 'Notification not found' });
  res.status(200).json({ notification });
};

// === Mark All as Read ===
exports.markAllAsRead = async (req, res) => {
  await Notification.markAllRead(req.user._id);
  res.status(200).json({ message: 'All notifications marked as read' });
};
