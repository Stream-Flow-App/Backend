const validator = require('validator');
const { sendEmail } = require('../utils/sendEmail');
const { escapeHtml } = require('../utils/access');

const LONGEST = { name: 100, email: 254, subject: 200, message: 5000 };

/** A message from the Support page to our own inbox. Answering it writes to the person who sent it. */
const sendContactEmail = async (req, res) => {
  const fields = Object.fromEntries(Object.keys(LONGEST).map((key) => [key, typeof req.body?.[key] === 'string' ? req.body[key].trim() : '']));
  const { name, email, message } = fields;
  const subject = fields.subject.replace(/\s+/g, ' ');

  if (!name || !email || !subject || !message) {
    return res.status(400).json({ success: false, message: 'Please provide all required fields.' });
  }
  if (!validator.isEmail(email)) return res.status(400).json({ success: false, message: 'Please enter a valid email.' });
  const long = Object.keys(LONGEST).find((key) => fields[key].length > LONGEST[key]);
  if (long) return res.status(400).json({ success: false, message: `The ${long} is too long.` });

  try {
    await sendEmail(process.env.EMAIL_USER, `StreamFlow Contact: ${subject}`, `
      <h3>New Contact Form Submission</h3>
      <p><strong>Name:</strong> ${escapeHtml(name)}</p>
      <p><strong>Email:</strong> ${escapeHtml(email)}</p>
      <p><strong>Subject:</strong> ${escapeHtml(subject)}</p>
      <br/>
      <h4>Message:</h4>
      <p>${escapeHtml(message).replace(/\n/g, '<br/>')}</p>
    `, { replyTo: email });
    res.status(200).json({ success: true, message: 'Message sent successfully.' });
  } catch (error) {
    console.error('The contact email was not sent:', error.message);
    res.status(500).json({ success: false, message: 'Server error while sending message.' });
  }
};

module.exports = {
  sendContactEmail,
};
