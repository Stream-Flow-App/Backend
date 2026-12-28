const nodemailer = require('nodemailer');

const WAIT = 10_000;

/** Over the web, because free servers such as Render's close the ports that ordinary email uses. */
const viaBrevo = async (from, { to, subject, html, replyTo }) => {
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': process.env.BREVO_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sender: { name: 'StreamFlow', email: from },
      to: [{ email: to }],
      subject,
      htmlContent: html,
      ...(replyTo && { replyTo: { email: replyTo } }),
    }),
    signal: AbortSignal.timeout(WAIT),
  });
  if (!res.ok) {
    const { message } = await res.json().catch(() => ({}));
    throw new Error(`Brevo refused the email (${res.status}): ${message || 'no reason given'}`);
  }
};

const viaGmail = (from, mail) => nodemailer.createTransport({
  service: 'gmail',
  auth: { user: from, pass: process.env.EMAIL_PASS },
  connectionTimeout: WAIT,
}).sendMail({ from, ...mail });

/** Sends one email from EMAIL_USER, or throws. With BREVO_API_KEY it goes through Brevo, otherwise through Gmail. */
exports.sendEmail = async (to, subject, html, { replyTo } = {}) => {
  const from = process.env.EMAIL_USER;
  if (!to || !from) throw new Error(to ? 'EMAIL_USER is missing' : 'The email has no receiver');
  await (process.env.BREVO_API_KEY ? viaBrevo : viaGmail)(from, { to, subject, html, ...(replyTo && { replyTo }) });
};
