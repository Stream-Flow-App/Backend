/** What the staff wrote as a reason, or nothing. */
module.exports = (value) => (typeof value === 'string' ? value.trim().slice(0, 500) : '');
