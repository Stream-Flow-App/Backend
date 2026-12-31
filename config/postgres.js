const { Pool } = require('pg');

let pool;

function connect() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is missing');
  const url = new URL(process.env.DATABASE_URL);
  // A database beside the server, such as in Docker, says so with ?sslmode=disable
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.searchParams.get('sslmode') === 'disable';
  url.searchParams.delete('sslmode'); // decided below, or it would override the ssl option
  // Set DATABASE_CA to the certificate from Supabase to also check who is answering.
  const ca = process.env.DATABASE_CA?.replace(/\\n/g, '\n');
  const ssl = local ? false : ca ? { ca } : { rejectUnauthorized: false };
  pool = new Pool({ connectionString: url.toString(), ssl, max: 8, connectionTimeoutMillis: 10_000 });
  pool.on('error', (err) => console.error('PostgreSQL connection lost:', err.message));
}

const db = {
  query(text, values) {
    if (!pool) connect();
    return pool.query(text, values);
  },
};

/** Everything inside happens together, or not at all. */
async function tx(work) {
  if (!pool) connect();
  const client = await pool.connect();
  let broken;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch((e) => { broken = e; });
    throw err;
  } finally {
    client.release(broken);
  }
}

const close = async () => { const old = pool; pool = undefined; await old?.end(); };

/** True when a value that must be unique, such as an email, is already taken. */
const isTaken = (err) => err?.code === '23505';

module.exports = { db, tx, close, isTaken };
