// db.js
const crypto = require('crypto');
const { Pool } = require('pg');

const isLocal =
  !process.env.DATABASE_URL ||
  process.env.DATABASE_URL.includes('localhost') ||
  process.env.DATABASE_URL.includes('127.0.0.1');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: isLocal ? false : { rejectUnauthorized: false },
});

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, key] = storedHash.split(':');
  const keyBuf = Buffer.from(key, 'hex');
  const derivedBuf = crypto.scryptSync(String(password), salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE,
      student_no TEXT UNIQUE,
      full_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('student', 'admin', 'super_admin')),
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );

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

  // Seed Clinic Head (Admin) account from environment variables if not present
  const adminUser = (process.env.ADMIN_USERNAME || 'admin').trim();
  const adminPass = process.env.ADMIN_PASSWORD || 'admin123';
  const adminName = process.env.ADMIN_DISPLAY_NAME || 'Jennifer Ayento (Clinic Head)';

  const existingAdmin = await pool.query(
    'SELECT id FROM users WHERE username = $1 LIMIT 1',
    [adminUser]
  );
  if (existingAdmin.rows.length === 0) {
    await pool.query(
      `INSERT INTO users (username, full_name, password_hash, role, is_active)
       VALUES ($1, $2, $3, 'admin', TRUE)`,
      [adminUser, adminName, hashPassword(adminPass)]
    );
  }

  // Seed UB Services Super Admin ("VIP Pass") account from environment variables if not present
  const vipUser = (process.env.SUPER_ADMIN_USERNAME || 'ub_superadmin').trim();
  const vipPass = process.env.SUPER_ADMIN_PASSWORD || 'UBServicesVIP@2026';
  const vipName = process.env.SUPER_ADMIN_DISPLAY_NAME || 'UB Services Super Admin (VIP)';

  const existingVip = await pool.query(
    'SELECT id FROM users WHERE username = $1 LIMIT 1',
    [vipUser]
  );
  if (existingVip.rows.length === 0) {
    await pool.query(
      `INSERT INTO users (username, full_name, password_hash, role, is_active)
       VALUES ($1, $2, $3, 'super_admin', TRUE)`,
      [vipUser, vipName, hashPassword(vipPass)]
    );
  }

  // Seed UB Services Main Front Page Redirect URL if provided in environment
  const envPortalUrl = (process.env.UB_SERVICES_PORTAL_URL || '').trim();
  if (envPortalUrl) {
    await pool.query(
      `INSERT INTO system_settings (key, value)
       VALUES ('ub_services_portal_url', $1)
       ON CONFLICT (key) DO NOTHING`,
      [envPortalUrl]
    );
  }
}

function isWebUrl(value) {
  if (!value || /[\s\[\]()<>]/.test(value)) return false; // rejects Markdown links and stray brackets
  try {
    const u = new URL(value);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

async function getUbServicesPortalUrl() {
  const { rows } = await pool.query(
    `SELECT value FROM system_settings WHERE key = 'ub_services_portal_url' LIMIT 1`
  );
  const saved = rows.length ? rows[0].value.trim() : '';
  const candidate = saved || (process.env.UB_SERVICES_PORTAL_URL || '').trim();
  return isWebUrl(candidate) ? candidate : ''; // invalid values fall back to the clinic login page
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
  hashPassword,
  verifyPassword,
  getUbServicesPortalUrl,
  logRfidVisit,
};