// db.js
const { Pool } = require('pg');

const isLocalDb =
  process.env.DATABASE_URL &&
  (process.env.DATABASE_URL.includes('localhost') ||
    process.env.DATABASE_URL.includes('127.0.0.1'));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: isLocalDb ? false : { rejectUnauthorized: false },
});

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS students (
      id SERIAL PRIMARY KEY,
      student_no TEXT UNIQUE,
      full_name TEXT NOT NULL,
      course TEXT,
      rfid TEXT UNIQUE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS visits (
      id SERIAL PRIMARY KEY,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      method TEXT NOT NULL DEFAULT 'manual',
      reason TEXT,
      logged_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS appointments (
      id SERIAL PRIMARY KEY,
      full_name TEXT NOT NULL,
      student_no TEXT,
      contact TEXT,
      preferred_date DATE NOT NULL,
      preferred_time TEXT,
      reason TEXT,
      status TEXT DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
}

async function searchStudents(query) {
  const q = `%${(query || '').trim()}%`;
  const { rows } = await pool.query(
    `SELECT id, student_no, full_name, course, rfid
     FROM students
     WHERE full_name ILIKE $1
        OR COALESCE(student_no, '') ILIKE $1
        OR COALESCE(rfid, '') ILIKE $1
     ORDER BY full_name ASC
     LIMIT 25`,
    [q]
  );
  return rows;
}

async function logRfidVisit(rfid) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const studentRes = await client.query(
      'SELECT id, full_name FROM students WHERE rfid = $1',
      [rfid.trim()]
    );
    if (!studentRes.rows.length) {
      await client.query('ROLLBACK');
      return { found: false };
    }
    const student = studentRes.rows[0];

    await client.query('SELECT pg_advisory_xact_lock($1)', [student.id]);

    const recent = await client.query(
      `SELECT id FROM visits
       WHERE student_id = $1 AND logged_at > NOW() - INTERVAL '10 seconds'
       LIMIT 1`,
      [student.id]
    );

    if (recent.rows.length) {
      await client.query('COMMIT');
      return { found: true, duplicate: true, student };
    }

    const inserted = await client.query(
      `INSERT INTO visits (student_id, method) VALUES ($1, 'rfid') RETURNING *`,
      [student.id]
    );
    await client.query('COMMIT');
    return { found: true, duplicate: false, student, visit: inserted.rows[0] };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { pool, initDb, searchStudents, logRfidVisit };
