const isId = (value) => typeof value === 'string' && /^[0-9a-f]{24}$/.test(value);

module.exports = { isId };
