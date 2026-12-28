/** Reads page and limit, never more than 100 at a time. */
const pageOf = (query, fallback) => {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || fallback));
  return { page, limit, skip: (page - 1) * limit };
};

/** A text field: left alone when it was not sent, back to the default when it was emptied. */
const textOf = (value, empty = 'No Description') => (value === undefined ? undefined : String(value ?? '').trim() || empty);

const kept = new Map();

/** Keeps an answer for 30 seconds. People searching the same thing at once share one lookup. */
const remember = (key, load, ms = 30_000) => {
  const old = kept.get(key);
  if (old && old.until > Date.now()) return old.value;
  const value = load();
  kept.set(key, { value, until: Date.now() + ms });
  value.catch(() => kept.delete(key));
  if (kept.size > 500) kept.delete(kept.keys().next().value);
  return value;
};

/** Drops the kept answers whose key starts like this, because what they tell has changed. */
const forget = (start) => { for (const key of kept.keys()) if (key.startsWith(start)) kept.delete(key); };

module.exports = { pageOf, textOf, remember, forget };
