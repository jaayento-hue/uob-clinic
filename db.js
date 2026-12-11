// db.js
const { Pool } = require('pg');

const isLocal =
  !process.env.DATABASE_URL ||
  process.env.DATABASE_URL.includes('localhost') ||
  process.env.DATABASE_URL.includes('127.0.0.1');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: isLocal ? false : { rejectUnauthorized: false },
});

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS students (
      id SERIAL PRIMARY KEY,
      student_no TEXT UNIQUE,
      full_name TEXT NOT NULL,
      department TEXT,
      course TEXT,
      year_level TEXT,
      rfid TEXT UNIQUE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    ALTER TABLE students ADD COLUMN IF NOT EXISTS department TEXT;
    ALTER TABLE students ADD COLUMN IF NOT EXISTS year_level TEXT;

    CREATE TABLE IF NOT EXISTS visits (
      id SERIAL PRIMARY KEY,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      method TEXT NOT NULL DEFAULT 'manual',
      purpose TEXT DEFAULT 'Consultation',
      reason TEXT,
      logged_at TIMESTAMPTZ DEFAULT NOW()
    );

    ALTER TABLE visits ADD COLUMN IF NOT EXISTS purpose TEXT DEFAULT 'Consultation';

    CREATE TABLE IF NOT EXISTS appointments (
      id SERIAL PRIMARY KEY,
      full_name TEXT NOT NULL,
      contact TEXT,
      preferred_date DATE NOT NULL,
      preferred_time TEXT,
      reason TEXT,
      status TEXT DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    ALTER TABLE appointments ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'pending';

    CREATE TABLE IF NOT EXISTS student_accounts (
      id SERIAL PRIMARY KEY,
      email TEXT NOT NULL,
      student_no TEXT NOT NULL,
      full_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
}

async function logRfidVisit(rawRfid, purpose = 'Consultation', reason = null) {
  const rfid = String(rawRfid || '').trim();
  if (!rfid) return { found: false };

  const studentRes = await pool.query(
    'SELECT * FROM students WHERE rfid = $1 LIMIT 1',
    [rfid]
  );
  if (studentRes.rows.length === 0) return { found: false };

  const student = studentRes.rows[0];

  const dupRes = await pool.query(
    `SELECT id FROM visits
     WHERE student_id = $1 AND logged_at > NOW() - INTERVAL '30 seconds'
     LIMIT 1`,
    [student.id]
  );
  if (dupRes.rows.length > 0) {
    return { found: true, duplicate: true, student };
  }

  const visitRes = await pool.query(
    `INSERT INTO visits (student_id, method, purpose, reason)
     VALUES ($1, 'rfid', $2, $3) RETURNING *`,
    [student.id, purpose || 'Consultation', reason]
  );
  return { found: true, duplicate: false, student, visit: visitRes.rows[0] };
}

module.exports = {
  pool,
  initDb,
  logRfidVisit,
};