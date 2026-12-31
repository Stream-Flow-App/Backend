const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
// Taken before the helper replaces it, so this is the real one. fetch is replaced below: nothing is ever sent.
const { sendEmail } = require('../utils/sendEmail');
const nodemailer = require('nodemailer');
const { start, stop, visitor, outbox } = require('./helpers/setup');

before(start);
after(stop);
beforeEach(() => { outbox.length = 0; delete outbox.trouble; });

const withBrevo = async (t, answer, work) => {
  process.env.BREVO_API_KEY = 'test-key';
  t.after(() => { process.env.BREVO_API_KEY = ''; });
  const call = t.mock.method(globalThis, 'fetch', async () => answer);
  await work();
  return call.mock.calls.map((c) => c.arguments);
};

test('with a Brevo key an email goes over the web, from our own address', async (t) => {
  const [[url, options]] = await withBrevo(t, new Response('{"messageId":"1"}', { status: 201 }),
    () => sendEmail('fan@example.com', 'Hello', '<p>Hi</p>', { replyTo: 'me@example.com' }));
  assert.equal(url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal(options.headers['api-key'], 'test-key');
  assert.deepEqual(JSON.parse(options.body), {
    sender: { name: 'StreamFlow', email: 'support@example.com' }, to: [{ email: 'fan@example.com' }],
    subject: 'Hello', htmlContent: '<p>Hi</p>', replyTo: { email: 'me@example.com' },
  });
});

test('a refused email is an error with the reason and without the key', async (t) => {
  await withBrevo(t, new Response('{"message":"sender not valid"}', { status: 400 }), () => assert.rejects(
    sendEmail('fan@example.com', 'Hello', 'Hi'),
    (err) => /400.*sender not valid/.test(err.message) && !err.message.includes('test-key'),
  ));
});

test('without a Brevo key an email goes through Gmail', async (t) => {
  const sent = [];
  t.mock.method(nodemailer, 'createTransport', () => ({ sendMail: async (mail) => sent.push(mail) }));
  await sendEmail('fan@example.com', 'Hello', 'Hi');
  assert.deepEqual(sent, [{ from: 'support@example.com', to: 'fan@example.com', subject: 'Hello', html: 'Hi' }]);
});

test('with SMTP_URL an email goes through that mail server', async (t) => {
  process.env.SMTP_URL = 'smtp://mail:1025';
  t.after(() => { delete process.env.SMTP_URL; });
  const sent = [];
  t.mock.method(nodemailer, 'createTransport', ({ url }) => ({ sendMail: async (mail) => sent.push([url, mail.to]) }));
  await sendEmail('fan@example.com', 'Hello', 'Hi');
  assert.deepEqual(sent, [['smtp://mail:1025', 'fan@example.com']]);
});

test('an email without a receiver is refused', () => assert.rejects(sendEmail('', 'Hello', 'Hi'), /no receiver/));

const good = { name: 'Fan', email: 'fan@example.com', subject: 'Hi\r\nthere', message: 'First <b>line</b>\nSecond' };
const write = (body, who = visitor()) => who.post('/api/contact').send(body);

test('the contact form writes to our inbox, and an answer goes to the sender', async () => {
  assert.equal((await write(good)).status, 200);
  const [{ to, subject, html, replyTo }] = outbox;
  assert.deepEqual([to, subject, replyTo], ['support@example.com', 'StreamFlow Contact: Hi there', 'fan@example.com']);
  assert.match(html, /First &lt;b&gt;line&lt;\/b&gt;<br\/>Second/);
});

test('a contact message that is empty, too long or without a real email is refused', async () => {
  for (const bad of [{ name: '' }, { message: '   ' }, { message: 'x'.repeat(5001) }, { email: 'nobody' }, { subject: { a: 1 } }]) {
    assert.equal((await write({ ...good, ...bad })).status, 400, JSON.stringify(bad).slice(0, 40));
  }
  assert.equal(outbox.length, 0);
});

test('when the email cannot be sent, the contact form says so', async (t) => {
  t.mock.method(console, 'error', () => {});
  outbox.trouble = () => Promise.reject(new Error('mail server is down'));
  assert.equal((await write(good)).status, 500);
});

test('one visitor cannot send many contact messages in a row', async () => {
  const who = visitor();
  const statuses = [];
  for (let i = 0; i < 6; i += 1) statuses.push((await write(good, who)).status);
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
});
