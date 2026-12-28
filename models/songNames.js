const { db } = require('../config/postgres');
const refuse = require('../utils/refuse');

/** The two kinds of names a song links to. Each name is one row, however people write it. */
const KINDS = {
  artists: { links: 'song_artists', between: /[,;]|\s(?:ft|feat)\.?\s/i, most: 10 },
  genres: { links: 'song_genres', between: /[,;/|]/, most: 5 },
};

const tidy = (name) => String(name).trim().replace(/\s+/g, ' ').slice(0, 100);
const isName = (name) => /[\p{L}\p{N}]/u.test(name);
/** A genre typed without capitals gets them. Artists keep theirs, because some want none. */
const withCapitals = (name) => (name === name.toLowerCase() ? name.replace(/(^|[\s-])\p{L}/gu, (start) => start.toUpperCase()) : name);

/** ["Tyler, The Baker"] in place of ["Tyler", "The Baker"], when that is a name we know. */
const joinKnown = async (parts, table, client) => {
  const runs = parts.flatMap((_, from) => parts.slice(from + 1).map((_, i) => ({ from, to: from + i + 2, name: parts.slice(from, from + i + 2).join(', ') })));
  if (!runs.length) return parts;
  const { rows } = await client.query(`SELECT w.place FROM unnest($1::text[]) WITH ORDINALITY w(name, place) JOIN ${table} n ON name_key(n.name) = name_key(w.name)`, [runs.map((r) => r.name)]);
  const known = rows.map((r) => runs[r.place - 1]).sort((a, b) => a.from - b.from || b.to - a.to);
  const names = [];
  for (let at = 0; at < parts.length;) {
    const run = known.find((r) => r.from === at);
    names.push(run ? run.name : parts[at]);
    at = run ? run.to : at + 1;
  }
  return names;
};

/** The names in what a form sent. A list holds whole names, a text is split. */
exports.read = async (kind, value, client = db) => {
  const { between, most } = KINDS[kind];
  let list = value;
  if (typeof value === 'string' && value.trim().startsWith('[')) {
    try { list = JSON.parse(value); } catch { /* an ordinary name that starts with a bracket */ }
  }
  const parts = Array.isArray(list) ? list : String(list ?? '').split(between);
  const clean = parts.map(tidy).filter(isName).slice(0, most);
  if (!clean.length) throw refuse(400, kind === 'artists' ? 'At least one singer is required.' : 'Genre is required.');
  if (kind === 'genres') return clean.map(withCapitals);
  return Array.isArray(list) ? clean : joinKnown(clean, kind, client);
};

/** Makes these the names of the song, in this order. A name nobody uses any more takes the new spelling. */
exports.link = async (client, songId, kind, names) => {
  const { links } = KINDS[kind];
  await client.query(`DELETE FROM ${links} WHERE song_id = $1`, [songId]);
  await client.query(
    `INSERT INTO ${kind} (name) SELECT DISTINCT ON (name_key(n)) n FROM unnest($1::text[]) n ORDER BY name_key(n)
     ON CONFLICT (name_key(name)) DO UPDATE SET name = EXCLUDED.name WHERE NOT EXISTS (SELECT 1 FROM ${links} l WHERE l.name = ${kind}.name)`, [names]);
  await client.query(
    `INSERT INTO ${links} (song_id, name, position) SELECT $1, n.name, min(w.place)
     FROM unnest($2::text[]) WITH ORDINALITY w(name, place) JOIN ${kind} n ON name_key(n.name) = name_key(w.name) GROUP BY n.name`, [songId, names]);
};
