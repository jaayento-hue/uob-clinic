// server.js
require('dotenv').config();
const path = require('path');
const express = require('express');
const session = require('express-session');
const { pool, initDb, logRfidVisit } = require('./db');
const healthRecordRoute = require('./healthRecordRoute');
const adminReportsRoute = require('./adminReportsRoute');

const app = express();
const PORT = process.env.PORT || 3000;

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
      maxAge: 1000 * 60 * 60 * 8,
    },
  })
);

app.use(express.static(path.join(__dirname, 'public')));

function requireAdmin(req, res, next) {
  if (req.session && req.session.isAdmin) return next();
  return res.status(401).json({ error: 'Admin login required.' });
}

app.get('/api/health', (_req, res) => res.json({ ok: true }));

// Register Student -> Long Bond Paper (8.5 x 13 in) PDF
app.use(healthRecordRoute);

// Public: Book Appointment / Consultation Request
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

// Public: Student Account Link Request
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

// Front-Desk RFID Kiosk & Student Search (works with or without RFID)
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

// Kiosk: Today's Log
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

// Admin Auth
app.get('/api/admin/me', (req, res) => {
  res.json({
    isAdmin: Boolean(req.session && req.session.isAdmin),
    adminName: process.env.ADMIN_DISPLAY_NAME || 'Jennifer Ayento (Admin)',
  });
});

app.post('/api/admin/login', (req, res) => {
  const { username, password } = req.body || {};
  const validUser = process.env.ADMIN_USERNAME || 'admin';
  const validPass = process.env.ADMIN_PASSWORD || 'admin123';
  if (username === validUser && password === validPass) {
    req.session.isAdmin = true;
    return res.json({ ok: true });
  }
  return res.status(401).json({ error: 'Invalid admin credentials.' });
});

app.post('/api/admin/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

// Admin PDF Reports
app.use(requireAdmin, adminReportsRoute);

// Admin: Add & Delete Students
app.post('/api/students', requireAdmin, async (req, res) => {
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

app.delete('/api/students/:id', requireAdmin, async (req, res) => {
  try {
    await pool.query('DELETE FROM students WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to delete student.' });
  }
});

// Admin: Full Clinic Records (Tab 2)
app.get('/api/visits', requireAdmin, async (req, res) => {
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

// Admin: Analytics (Tab 3)
app.get('/api/admin/analytics', requireAdmin, async (req, res) => {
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

// Admin: Consultation Requests (Tab 5)
app.get('/api/appointments', requireAdmin, async (req, res) => {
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

app.patch('/api/appointments/:id', requireAdmin, async (req, res) => {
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

// Admin: Student Accounts (Tab 6)
app.get('/api/admin/student-accounts', requireAdmin, async (_req, res) => {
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

app.patch('/api/admin/student-accounts/:id', requireAdmin, async (req, res) => {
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