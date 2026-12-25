const { Pool } = require('pg');
const bcrypt = require('bcryptjs');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL?.includes('localhost') ? false : { rejectUnauthorized: false }
});

async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
      created_at TIMESTAMPTZ DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      team_a TEXT NOT NULL,
      team_b TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'live',
      current_innings INT NOT NULL DEFAULT 1,
      last_seq INT NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS balls (
      id BIGSERIAL PRIMARY KEY,
      match_id TEXT NOT NULL REFERENCES matches(id),
      seq INT NOT NULL,
      innings INT NOT NULL,
      over_number INT NOT NULL,
      ball_in_over INT NOT NULL,
      is_legal BOOLEAN NOT NULL,
      batsman TEXT NOT NULL,
      bowler TEXT NOT NULL,
      runs_batter INT NOT NULL DEFAULT 0,
      extras INT NOT NULL DEFAULT 0,
      is_wicket BOOLEAN NOT NULL DEFAULT false,
      commentary TEXT,
      created_at TIMESTAMPTZ DEFAULT now(),
      UNIQUE (match_id, seq)
    );

    CREATE TABLE IF NOT EXISTS predictions (
      id SERIAL PRIMARY KEY,
      match_id TEXT NOT NULL REFERENCES matches(id),
      user_id INT NOT NULL REFERENCES users(id),
      innings INT NOT NULL,
      over_number INT NOT NULL,
      bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
      points_awarded INT,
      created_at TIMESTAMPTZ DEFAULT now(),
      UNIQUE (match_id, user_id, innings, over_number)
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id BIGSERIAL PRIMARY KEY,
      match_id TEXT NOT NULL REFERENCES matches(id),
      user_id INT NOT NULL REFERENCES users(id),
      text TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);

  // Seed demo match
  await pool.query(`
    INSERT INTO matches (id, title, team_a, team_b)
    VALUES ('demo', 'IND vs AUS - Live Demo', 'IND', 'AUS')
    ON CONFLICT (id) DO NOTHING
  `);

  // Seed test accounts (admin & fan)
  const adminHash = await bcrypt.hash('admin123', 10);
  const fanHash = await bcrypt.hash('fan123', 10);

  await pool.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ('admin@krikbuzz.live', $1, 'Admin', 'admin')
     ON CONFLICT (email) DO NOTHING`,
    [adminHash]
  );
  await pool.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ('fan@krikbuzz.live', $1, 'Demo Fan', 'fan')
     ON CONFLICT (email) DO NOTHING`,
    [fanHash]
  );
}

module.exports = { pool, initDB };