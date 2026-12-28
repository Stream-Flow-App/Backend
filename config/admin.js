const User = require('../models/user.Model');
const hash = require('../utils/hash');
const crypto = require('crypto');

// These passwords were once written in the public code, so no account may keep using them.
const PUBLISHED = ['Admin@123', 'Password@123', 'davidguetta123', 'password123'];
const isPublished = async (hashed) => {
  for (const old of PUBLISHED) if (await hash.comparePassword(old, hashed)) return true;
  return false;
};

/**
 * Makes sure there is an administrator, with a password that comes only from the environment.
 * Set ADMIN_PASSWORD (and ADMIN_EMAIL for a new one) on the server, start it once, then remove ADMIN_PASSWORD.
 */
module.exports = async function secureAdmin() {
  const wanted = process.env.ADMIN_PASSWORD;
  if (wanted && (wanted.length < 12 || PUBLISHED.includes(wanted))) {
    console.error('ADMIN_PASSWORD was ignored: use at least 12 characters.');
    return;
  }

  const { admins, demo } = await User.forAdminCheck();
  if (!admins.length) {
    if (!wanted || !process.env.ADMIN_EMAIL) {
      console.warn('There is no admin. Set ADMIN_EMAIL and ADMIN_PASSWORD to create one.');
      return;
    }
    await User.create({ name: 'Super Admin', username: 'admin', email: process.env.ADMIN_EMAIL, password: await hash.hashPassword(wanted), role: 'admin' });
    console.log('The admin account was created.');
    return;
  }

  for (const admin of admins) {
    const published = await isPublished(admin.password);
    const main = process.env.ADMIN_EMAIL ? User.mailbox(admin.email) === User.mailbox(process.env.ADMIN_EMAIL) : admin.username === 'admin';
    if (!published && !(wanted && main)) continue;
    if (wanted && main && await hash.comparePassword(wanted, admin.password)) continue;
    await User.setPassword(admin._id, await hash.hashPassword(wanted && main ? wanted : crypto.randomBytes(32).toString('hex')));
    console.warn(wanted && main ? 'The admin password was replaced.' : `Admin "${admin.username}" was using a published password, so it was locked. Set ADMIN_PASSWORD to open the account again.`);
  }

  // The demo artists were made by the seed scripts, which also had their password in the code
  for (const user of demo) {
    if (!await isPublished(user.password)) continue;
    await User.setPassword(user._id, await hash.hashPassword(crypto.randomBytes(32).toString('hex')));
    console.warn(`"${user.username}" was using a published password, so it was locked.`);
  }
};
