const fs = require('node:fs');
const path = require('node:path');
const { tx } = require('../config/postgres');

const FOLDER = path.join(__dirname, 'migrations');

/** Runs the SQL files that this database has not seen yet, in order. Two servers starting together take turns. */
module.exports = async function migrate() {
  await tx(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext('streamflow-migrations'))");
    await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, ran_at timestamptz NOT NULL DEFAULT now())');
    await db.query('ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY');
    const done = new Set((await db.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    for (const name of fs.readdirSync(FOLDER).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(name)) continue;
      await db.query(fs.readFileSync(path.join(FOLDER, name), 'utf8'));
      await db.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
      console.log(`Database updated: ${name}`);
    }
  });
};
