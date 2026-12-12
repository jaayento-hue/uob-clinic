// server.js
require('dotenv').config();
const path = require('path');
const express = require('express');
const session = require('express-session');
const {
  pool,
  initDb,
  hashPassword,
  verifyPassword,
  getUbServicesPortalUrl,
  logRfidVisit,
} = require('./db');
const healthRecordRoute = require('./healthRecordRoute');
const adminReportsRoute = require('./adminReportsRoute');

const app = express();
const PORT = process.env.PORT || 3000;
const STUDENT_IDLE_TIMEOUT_MS = 60 * 1000; // 1 minute (60 seconds) strictly for Students

app.set('trust proxy', 1);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(
  session({
    secret: process.env.SESSION_SECRET || 'clinic-dev-secret',
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 1000 * 60 * 60 * 8, // 8 hours for Admin & Super Admin
    },
  })
);

// Server-side 60-second idle timeout enforcement specifically for 'student' role
async function enforceStudentIdleTimeout(req, res, next) {
  if (!req.session || !req.session.user) return next();
  if (req.session.user.role !== 'student') return next(); // Excluded for admin & super_admin

  const now = Date.now();
  const last = req.session.lastActivity || now;
  if (now - last > STUDENT_IDLE_TIMEOUT_MS) {
    const ubPortalUrl = await getUbServicesPortalUrl();
    const fallbackUrl = '/login?timedOut=1';
    return req.session.destroy(() => {
      res.clearCookie('connect.sid');
      return res.status(401).json({
        error: 'Student session expired after 1 minute of inactivity.',
        timedOut: true,
        redirectUrl: ubPortalUrl || fallbackUrl,
      });
    });
  }

  if (req.query.passive !== '1') {
    req.session.lastActivity = now;
  }
  return next();
}

app.use('/api', enforceStudentIdleTimeout);
app.use(express.static(path.join(__dirname, 'public')));

// Role-Based Access Control (RBAC) Middlewares
function requireAuth(req, res, next) {
  if (req.session && req.session.user) return next();
  return res.status(401).json({ error: 'Authentication required.' });
}

function requireAdminOrSuper(req, res, next) {
  const role = req.session && req.session.user && req.session.user.role;
  if (role === 'admin' || role === 'super_admin') return next();
  return res.status(403).json({ error: 'Clinic Head (Admin) or Super Admin access required.' });
}

function requireSuperAdmin(req, res, next) {
  const role = req.session && req.session.user && req.session.user.role;
  if (role === 'super_admin') return next();
  return res.status(403).json({ error: 'Super Admin (VIP Pass) access required.' });
}

// Direct Entry Point Routes for Main University of Bohol Services Portal
app.get(['/login', '/vip-login'], (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/api/health', (_req, res) => res.json({ ok: true }));

// Portal Integration URLs & Configuration
app.get('/api/portal-config', async (req, res) => {
  try {
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const ubPortalLogoutUrl = await getUbServicesPortalUrl();
    res.json({
      loginUrl: `${baseUrl}/login`,
      vipLoginUrl: `${baseUrl}/vip-login`,
      ubPortalLogoutUrl,
      studentTimeoutSeconds: 60,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load portal configuration.' });
  }
});

// Current Authenticated User & Role
app.get('/api/auth/me', async (req, res) => {
  const ubPortalLogoutUrl = await getUbServicesPortalUrl();
  const user = (req.session && req.session.user) || null;
  res.json({
    user,
    isAuthenticated: Boolean(user),
    isAdmin: Boolean(user && (user.role === 'admin' || user.role === 'super_admin')),
    isSuperAdmin: Boolean(user && user.role === 'super_admin'),
    ubPortalLogoutUrl,
    studentTimeoutMs: STUDENT_IDLE_TIMEOUT_MS,
  });
});

// Standard Login Endpoint (Students & Clinic Head Admins)
app.post('/api/auth/login', async (req, res) => {
  try {
    const { identifier, password } = req.body || {};
    const cleanId = String(identifier || '').trim();
    if (!cleanId || !password) {
      return res.status(400).json({ error: 'Username / Student ID and password are required.' });
    }

    const { rows } = await pool.query(
      `SELECT * FROM users
       WHERE LOWER(username) = LOWER($1)
          OR LOWER(COALESCE(email, '')) = LOWER($1)
          OR LOWER(COALESCE(student_no, '')) = LOWER($1)
       LIMIT 1`,
      [cleanId]
    );

    if (!rows.length || !verifyPassword(password, rows[0].password_hash)) {
      return res.status(401).json({ error: 'Invalid login credentials.' });
    }

    const account = rows[0];
    if (!account.is_active) {
      return res.status(403).json({ error: 'This account has been deactivated. Contact the Super Admin.' });
    }

    req.session.user = {
      id: account.id,
      username: account.username,
      email: account.email,
      student_no: account.student_no,
      full_name: account.full_name,
      role: account.role,
    };
    req.session.lastActivity = Date.now();

    return res.json({ ok: true, user: req.session.user });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Login failed.' });
  }
});

// Exclusive Super Admin ("VIP Pass") Login Endpoint for UB Services Platform Super Admin
app.post('/api/auth/vip-login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    const cleanUser = String(username || '').trim();
    if (!cleanUser || !password) {
      return res.status(400).json({ error: 'Super Admin VIP username and password are required.' });
    }

    const { rows } = await pool.query(
      `SELECT * FROM users
       WHERE (LOWER(username) = LOWER($1) OR LOWER(COALESCE(email, '')) = LOWER($1))
         AND role = 'super_admin'
       LIMIT 1`,
      [cleanUser]
    );

    if (!rows.length || !verifyPassword(password, rows[0].password_hash)) {
      return res.status(401).json({ error: 'Invalid Super Admin VIP credentials.' });
    }

    const vip = rows[0];
    if (!vip.is_active) {
      return res.status(403).json({ error: 'Super Admin VIP account is disabled.' });
    }

    req.session.user = {
      id: vip.id,
      username: vip.username,
      email: vip.email,
      full_name: vip.full_name,
      role: 'super_admin',
    };
    req.session.lastActivity = Date.now();

    return res.json({ ok: true, user: req.session.user });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'VIP login failed.' });
  }
});

// Student Account Registration for Portal Login
app.post('/api/auth/register-student', async (req, res) => {
  try {
    const { student_no, full_name, email, password, department, course, year_level } = req.body || {};
    if (!student_no || !full_name || !email || !password) {
      return res.status(400).json({ error: 'Student ID, Full Name, Email, and Password are required.' });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    const cleanNo = String(student_no).trim();
    const cleanEmail = String(email).trim().toLowerCase();
    const cleanName = String(full_name).trim();

    const userRes = await pool.query(
      `INSERT INTO users (username, email, student_no, full_name, password_hash, role, is_active)
       VALUES ($1, $2, $3, $4, $5, 'student', TRUE)
       RETURNING id, username, email, student_no, full_name, role`,
      [cleanNo, cleanEmail, cleanNo, cleanName, hashPassword(password)]
    );

    await pool.query(
      `INSERT INTO students (student_no, full_name, department, course, year_level)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (student_no) DO NOTHING`,
      [
        cleanNo,
        cleanName,
        (department || '').trim() || null,
        (course || '').trim() || null,
        (year_level || '').trim() || null,
      ]
    );

    req.session.user = userRes.rows[0];
    req.session.lastActivity = Date.now();

    return res.status(201).json({ ok: true, user: req.session.user });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'A student account with that Student ID or Email already exists.' });
    }
    console.error(err);
    return res.status(500).json({ error: 'Failed to create student account.' });
  }
});

// Logout Endpoint -> Redirects Users Back to Main University of Bohol Services Front Page URL
app.post('/api/auth/logout', async (req, res) => {
  const ubPortalUrl = await getUbServicesPortalUrl();
  const reason = (req.body && req.body.reason) || 'manual';
  const fallbackUrl = reason === 'timeout' ? '/login?timedOut=1' : '/login?loggedOut=1';
  req.session.destroy(() => {
    res.clearCookie('connect.sid');
    res.json({
      ok: true,
      redirectUrl: ubPortalUrl || fallbackUrl,
      hasExternalPortal: Boolean(ubPortalUrl),
    });
  });
});

// Student Portal Self-Service Data
app.get('/api/student/my-dashboard', requireAuth, async (req, res) => {
  try {
    const u = req.session.user;
    const stuRes = await pool.query(
      `SELECT * FROM students WHERE student_no = $1 OR LOWER(full_name) = LOWER($2) LIMIT 1`,
      [u.student_no || u.username, u.full_name]
    );
    const student = stuRes.rows[0] || null;

    let visits = [];
    if (student) {
      const visRes = await pool.query(
        'SELECT * FROM visits WHERE student_id = $1 ORDER BY logged_at DESC LIMIT 50',
        [student.id]
      );
      visits = visRes.rows;
    }

    const apptRes = await pool.query(
      `SELECT * FROM appointments
       WHERE LOWER(full_name) = LOWER($1) OR COALESCE(contact, '') ILIKE $2
       ORDER BY created_at DESC LIMIT 20`,
      [u.full_name, `%${u.email || u.student_no || '___'}%`]
    );

    res.json({ student, visits, appointments: apptRes.rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load student dashboard.' });
  }
});

// Super Admin ("VIP Pass") Exclusive Endpoints: Manage Clinic Head Admins & UB Portal URL
app.get('/api/super-admin/admins', requireSuperAdmin, async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, username, email, full_name, role, is_active, created_at
       FROM users
       WHERE role IN ('admin', 'super_admin')
       ORDER BY CASE WHEN role = 'super_admin' THEN 0 ELSE 1 END, created_at DESC`
    );
    res.json({ admins: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load admin accounts.' });
  }
});

app.post('/api/super-admin/admins', requireSuperAdmin, async (req, res) => {
  try {
    const { username, full_name, email, password, role } = req.body || {};
    if (!username || !full_name || !password) {
      return res.status(400).json({ error: 'Username, Full Name, and Password are required.' });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    const assignedRole = role === 'super_admin' ? 'super_admin' : 'admin';
    const { rows } = await pool.query(
      `INSERT INTO users (username, email, full_name, password_hash, role, is_active)
       VALUES ($1, $2, $3, $4, $5, TRUE)
       RETURNING id, username, email, full_name, role, is_active, created_at`,
      [
        String(username).trim(),
        email && String(email).trim() ? String(email).trim().toLowerCase() : null,
        String(full_name).trim(),
        hashPassword(password),
        assignedRole,
      ]
    );
    res.status(201).json({ admin: rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'That username or email is already in use.' });
    }
    console.error(err);
    res.status(500).json({ error: 'Failed to create admin account.' });
  }
});

app.patch('/api/super-admin/admins/:id', requireSuperAdmin, async (req, res) => {
  try {
    const { full_name, email, password, is_active } = req.body || {};
    const targetId = Number(req.params.id);

    if (typeof is_active === 'boolean') {
      await pool.query('UPDATE users SET is_active = $1 WHERE id = $2', [is_active, targetId]);
    }
    if (full_name && String(full_name).trim()) {
      await pool.query('UPDATE users SET full_name = $1 WHERE id = $2', [String(full_name).trim(), targetId]);
    }
    if (email !== undefined) {
      const cleanEmail = email && String(email).trim() ? String(email).trim().toLowerCase() : null;
      await pool.query('UPDATE users SET email = $1 WHERE id = $2', [cleanEmail, targetId]);
    }
    if (password && String(password).trim()) {
      if (String(password).trim().length < 6) {
        return res.status(400).json({ error: 'New password must be at least 6 characters.' });
      }
      await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [
        hashPassword(String(password).trim()),
        targetId,
      ]);
    }
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update admin account.' });
  }
});

app.delete('/api/super-admin/admins/:id', requireSuperAdmin, async (req, res) => {
  try {
    const targetId = Number(req.params.id);
    if (req.session.user && req.session.user.id === targetId) {
      return res.status(400).json({ error: 'You cannot delete your own active Super Admin account.' });
    }
    await pool.query(`DELETE FROM users WHERE id = $1 AND role = 'admin'`, [targetId]);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to delete admin account.' });
  }
});

app.post('/api/super-admin/portal-url', requireSuperAdmin, async (req, res) => {
  try {
    const { ub_services_portal_url } = req.body || {};
    const cleanUrl = String(ub_services_portal_url || '').trim();
    if (!cleanUrl) {
      await pool.query(`DELETE FROM system_settings WHERE key = 'ub_services_portal_url'`);
      return res.json({ ok: true, ubPortalLogoutUrl: process.env.UB_SERVICES_PORTAL_URL || '' });
    }
    if (!/^https?:\/\/[^\s\[\]()<>]+$/i.test(cleanUrl) || !URL.canParse(cleanUrl)) {
      return res.status(400).json({ error: 'Enter a plain web address starting with https:// (no brackets or Markdown link text).' });
    }
    await pool.query(
      `INSERT INTO system_settings (key, value, updated_at)
       VALUES ('ub_services_portal_url', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [cleanUrl]
    );
    const effectiveUrl = await getUbServicesPortalUrl();
    res.json({ ok: true, ubPortalLogoutUrl: effectiveUrl });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to save UB Services portal URL.' });
  }
});

// Register Student -> Long Bond Paper (8.5 x 13 in) PDF
app.use(healthRecordRoute);

// Public / Student: Book Appointment / Consultation Request
app.post('/api/appointments', async (req, res) => {
  try {
    const { full_name, phone, email, preferred_date, preferred_time, reason } = req.body;
    if (!full_name || !phone || !preferred_date || !preferred_time || !reason) {
      return res.status(400).json({ error: 'Please fill in all required fields.' });
    }
    const contact = email ? `${phone.trim()} | ${email.trim()}` : phone.trim();
    const { rows } = await pool.query(
      `INSERT INTO appointments (full_name, contact, preferred_date, preferred_time, reason, status)
       VALUES ($1, $2, $3, $4, $5, 'pending') RETURNING *`,
      [full_name.trim(), contact, preferred_date, preferred_time, reason.trim()]
    );
    res.status(201).json({ appointment: rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to submit appointment.' });
  }
});

// Public / Student: Link Student ID Request
app.post('/api/student-accounts', async (req, res) => {
  try {
    const { email, student_no, full_name } = req.body;
    if (!email || !student_no || !full_name) {
      return res.status(400).json({ error: 'Email, Student ID, and Full Name are required.' });
    }
    const { rows } = await pool.query(
      `INSERT INTO student_accounts (email, student_no, full_name, status)
       VALUES ($1, $2, $3, 'pending') RETURNING *`,
      [email.trim(), student_no.trim(), full_name.trim()]
    );
    res.status(201).json({ account: rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to submit student account link.' });
  }
});

// Front-Desk RFID Kiosk & Student Search
app.get('/api/students/search', async (req, res) => {
  try {
    const { q = '', department = '', course = '', year_level = '' } = req.query;
    const clauses = [];
    const params = [];

    if (q.trim()) {
      params.push(`%${q.trim()}%`);
      clauses.push(
        `(full_name ILIKE $${params.length} OR COALESCE(student_no,'') ILIKE $${params.length} OR COALESCE(rfid,'') ILIKE $${params.length})`
      );
    }
    if (department) {
      params.push(department);
      clauses.push(`department = $${params.length}`);
    }
    if (course) {
      params.push(course);
      clauses.push(`course = $${params.length}`);
    }
    if (year_level) {
      params.push(year_level);
      clauses.push(`year_level = $${params.length}`);
    }

    const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';
    const { rows } = await pool.query(
      `SELECT * FROM students ${where} ORDER BY created_at DESC LIMIT 200`,
      params
    );
    res.json({ students: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load students.' });
  }
});

app.post('/api/visits/manual', async (req, res) => {
  try {
    const { student_id, purpose, reason } = req.body;
    if (!student_id) return res.status(400).json({ error: 'Student ID is required.' });
    const stuRes = await pool.query('SELECT * FROM students WHERE id = $1 LIMIT 1', [student_id]);
    if (!stuRes.rows.length) return res.status(404).json({ error: 'Student not found.' });

    const { rows } = await pool.query(
      `INSERT INTO visits (student_id, method, purpose, reason)
       VALUES ($1, 'manual', $2, $3) RETURNING *`,
      [student_id, purpose || 'Consultation', (reason || '').trim() || null]
    );
    res.status(201).json({ visit: rows[0], student: stuRes.rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to log visit.' });
  }
});

app.post('/api/visits/rfid', async (req, res) => {
  try {
    const result = await logRfidVisit(
      req.body.rfid || '',
      req.body.purpose || 'Consultation',
      (req.body.reason || '').trim() || null
    );
    if (!result.found) return res.status(404).json({ error: 'RFID card not registered.' });
    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to log RFID visit.' });
  }
});

app.get('/api/visits/today', async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT v.id, v.method, v.purpose, v.reason, v.logged_at,
              s.full_name, s.student_no, s.department, s.course, s.year_level, s.rfid
       FROM visits v
       JOIN students s ON s.id = v.student_id
       WHERE DATE(v.logged_at) = CURRENT_DATE
       ORDER BY v.logged_at DESC
       LIMIT 100`
    );
    res.json({ visits: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to load today's log." });
  }
});

// Admin & Super Admin PDF Reports
app.use(requireAdminOrSuper, adminReportsRoute);

// Admin & Super Admin: Add & Delete Students
app.post('/api/students', requireAdminOrSuper, async (req, res) => {
  try {
    const { student_no, full_name, department, course, year_level, rfid } = req.body;
    if (!full_name || !String(full_name).trim()) {
      return res.status(400).json({ error: 'Student full name is required.' });
    }
    const cleanRfid = rfid && String(rfid).trim() ? String(rfid).trim() : null;
    const cleanNo = student_no && String(student_no).trim() ? String(student_no).trim() : null;
    const { rows } = await pool.query(
      `INSERT INTO students (student_no, full_name, department, course, year_level, rfid)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [
        cleanNo,
        full_name.trim(),
        (department || '').trim() || null,
        (course || '').trim() || null,
        (year_level || '').trim() || null,
        cleanRfid,
      ]
    );
    res.status(201).json({ student: rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Student ID or RFID already exists.' });
    }
    console.error(err);
    res.status(500).json({ error: 'Failed to save student.' });
  }
});

app.delete('/api/students/:id', requireAdminOrSuper, async (req, res) => {
  try {
    await pool.query('DELETE FROM students WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to delete student.' });
  }
});

// Admin & Super Admin: Clinic Records
app.get('/api/visits', requireAdminOrSuper, async (req, res) => {
  try {
    const {
      period = 'all',
      from = '',
      to = '',
      q = '',
      purpose = '',
      department = '',
      course = '',
      year_level = '',
    } = req.query;

    const clauses = [];
    const params = [];

    if (period === 'today') {
      clauses.push(`DATE(v.logged_at) = CURRENT_DATE`);
    } else if (period === 'month') {
      clauses.push(`DATE_TRUNC('month', v.logged_at) = DATE_TRUNC('month', CURRENT_DATE)`);
    } else if (period === 'year') {
      clauses.push(`DATE_TRUNC('year', v.logged_at) = DATE_TRUNC('year', CURRENT_DATE)`);
    }

    if (from) {
      params.push(from);
      clauses.push(`DATE(v.logged_at) >= $${params.length}`);
    }
    if (to) {
      params.push(to);
      clauses.push(`DATE(v.logged_at) <= $${params.length}`);
    }
    if (q.trim()) {
      params.push(`%${q.trim()}%`);
      clauses.push(
        `(s.full_name ILIKE $${params.length} OR COALESCE(s.student_no,'') ILIKE $${params.length} OR COALESCE(v.reason,'') ILIKE $${params.length})`
      );
    }
    if (purpose) {
      params.push(purpose);
      clauses.push(`COALESCE(v.purpose, 'Consultation') = $${params.length}`);
    }
    if (department) {
      params.push(department);
      clauses.push(`s.department = $${params.length}`);
    }
    if (course) {
      params.push(course);
      clauses.push(`s.course = $${params.length}`);
    }
    if (year_level) {
      params.push(year_level);
      clauses.push(`s.year_level = $${params.length}`);
    }

    const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';
    const { rows } = await pool.query(
      `SELECT v.id, v.method, v.purpose, v.reason, v.logged_at,
              s.full_name, s.student_no, s.department, s.course, s.year_level, s.rfid
       FROM visits v
       JOIN students s ON s.id = v.student_id
       ${where}
       ORDER BY v.logged_at DESC
       LIMIT 200`,
      params
    );
    res.json({ visits: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load clinic records.' });
  }
});

// Admin & Super Admin: Analytics
app.get('/api/admin/analytics', requireAdminOrSuper, async (req, res) => {
  try {
    const day = req.query.day || new Date().toISOString().slice(0, 10);
    const month = req.query.month || day.slice(0, 7);
    const year = Number(req.query.year) || new Date().getFullYear();
    const scope = req.query.scope || 'month';

    const totalsRes = await pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE DATE(logged_at) = $1::date) AS day_visits,
         COUNT(*) FILTER (WHERE TO_CHAR(logged_at, 'YYYY-MM') = $2) AS month_visits,
         COUNT(*) FILTER (WHERE EXTRACT(YEAR FROM logged_at) = $3) AS year_visits,
         (SELECT COUNT(*) FROM students) AS total_students
       FROM visits`,
      [day, month, year]
    );

    let scopeWhere = '';
    const scopeParams = [];
    if (scope === 'day') {
      scopeWhere = 'WHERE DATE(v.logged_at) = $1::date';
      scopeParams.push(day);
    } else if (scope === 'month') {
      scopeWhere = `WHERE TO_CHAR(v.logged_at, 'YYYY-MM') = $1`;
      scopeParams.push(month);
    } else if (scope === 'year') {
      scopeWhere = 'WHERE EXTRACT(YEAR FROM v.logged_at) = $1';
      scopeParams.push(year);
    }

    const byPurpose = await pool.query(
      `SELECT COALESCE(v.purpose, 'Consultation') AS label, COUNT(*)::int AS count
       FROM visits v ${scopeWhere}
       GROUP BY label ORDER BY count DESC`,
      scopeParams
    );

    const byDepartment = await pool.query(
      `SELECT COALESCE(s.department, 'Unassigned') AS label, COUNT(*)::int AS count
       FROM visits v JOIN students s ON s.id = v.student_id ${scopeWhere}
       GROUP BY label ORDER BY count DESC`,
      scopeParams
    );

    const byYearLevel = await pool.query(
      `SELECT COALESCE(s.year_level, 'Unassigned') AS label, COUNT(*)::int AS count
       FROM visits v JOIN students s ON s.id = v.student_id ${scopeWhere}
       GROUP BY label ORDER BY count DESC`,
      scopeParams
    );

    res.json({
      totals: totalsRes.rows[0],
      byPurpose: byPurpose.rows,
      byDepartment: byDepartment.rows,
      byYearLevel: byYearLevel.rows,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load analytics.' });
  }
});

// Admin & Super Admin: Consultation Requests
app.get('/api/appointments', requireAdminOrSuper, async (req, res) => {
  try {
    const status = req.query.status || 'pending';
    const params = [];
    let where = '';
    if (status && status !== 'all') {
      params.push(status);
      where = `WHERE COALESCE(status, 'pending') = $1`;
    }
    const { rows } = await pool.query(
      `SELECT * FROM appointments ${where} ORDER BY created_at DESC LIMIT 100`,
      params
    );
    res.json({ appointments: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load consultation requests.' });
  }
});

app.patch('/api/appointments/:id', requireAdminOrSuper, async (req, res) => {
  try {
    const { status } = req.body;
    await pool.query('UPDATE appointments SET status = $1 WHERE id = $2', [
      status,
      req.params.id,
    ]);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update consultation request.' });
  }
});

// Admin & Super Admin: Student Account Links
app.get('/api/admin/student-accounts', requireAdminOrSuper, async (_req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT * FROM student_accounts ORDER BY created_at DESC LIMIT 100'
    );
    res.json({ accounts: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load student accounts.' });
  }
});

app.patch('/api/admin/student-accounts/:id', requireAdminOrSuper, async (req, res) => {
  try {
    const { status } = req.body;
    await pool.query('UPDATE student_accounts SET status = $1 WHERE id = $2', [
      status,
      req.params.id,
    ]);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update student account.' });
  }
});

initDb()
  .then(() => {
    app.listen(PORT, () => console.log(`Clinic server running on port ${PORT}`));
  })
  .catch((err) => {
    console.error('Database startup failed:', err);
    process.exit(1);
  });