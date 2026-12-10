// server.js
require('dotenv').config();
const path = require('path');
const express = require('express');
const session = require('express-session');
const { pool, initDb, searchStudents, logRfidVisit } = require('./db');
const healthRecordRoute = require('./healthRecordRoute');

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

// Book Appointment (no Specialty or Doctor fields)
app.post('/api/appointments', async (req, res) => {
  try {
    const { full_name, phone, email, preferred_date, preferred_time, reason } = req.body;
    if (!full_name || !phone || !preferred_date || !preferred_time || !reason) {
      return res.status(400).json({ error: 'Please fill in all required fields.' });
    }
    const contact = email ? `${phone.trim()} | ${email.trim()}` : phone.trim();
    const { rows } = await pool.query(
      `INSERT INTO appointments (full_name, contact, preferred_date, preferred_time, reason)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [full_name.trim(), contact, preferred_date, preferred_time, reason.trim()]
    );
    res.status(201).json({ appointment: rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to submit appointment.' });
  }
});

// Admin Auth
app.get('/api/admin/me', (req, res) => {
  res.json({ isAdmin: Boolean(req.session && req.session.isAdmin) });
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

// Admin: Add Student (RFID is optional!)
app.post('/api/students', requireAdmin, async (req, res) => {
  try {
    const { student_no, full_name, course, rfid } = req.body;
    if (!full_name || !String(full_name).trim()) {
      return res.status(400).json({ error: 'Student full name is required.' });
    }
    const cleanRfid = rfid && String(rfid).trim() ? String(rfid).trim() : null;
    const cleanNo = student_no && String(student_no).trim() ? String(student_no).trim() : null;
    const { rows } = await pool.query(
      `INSERT INTO students (student_no, full_name, course, rfid)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [cleanNo, full_name.trim(), (course || '').trim() || null, cleanRfid]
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

// Admin: Search Students (works by name, ID no, or RFID — even when RFID is empty)
app.get('/api/students/search', requireAdmin, async (req, res) => {
  try {
    const students = await searchStudents(req.query.q || '');
    res.json({ students });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Search failed.' });
  }
});

// Admin: Log Manual Attendance (for students with or without RFID)
app.post('/api/visits/manual', requireAdmin, async (req, res) => {
  try {
    const { student_id, reason } = req.body;
    if (!student_id) return res.status(400).json({ error: 'Student ID is required.' });
    const { rows } = await pool.query(
      `INSERT INTO visits (student_id, method, reason) VALUES ($1, 'manual', $2) RETURNING *`,
      [student_id, (reason || '').trim() || null]
    );
    res.status(201).json({ visit: rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to log visit.' });
  }
});

// Admin: Log RFID Attendance
app.post('/api/visits/rfid', requireAdmin, async (req, res) => {
  try {
    const result = await logRfidVisit(req.body.rfid || '');
    if (!result.found) return res.status(404).json({ error: 'RFID card not registered.' });
    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to log RFID visit.' });
  }
});

// Admin: Recent Visits & Appointments
app.get('/api/visits', requireAdmin, async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT v.id, v.method, v.reason, v.logged_at, s.full_name, s.student_no, s.course, s.rfid
     FROM visits v JOIN students s ON s.id = v.student_id
     ORDER BY v.logged_at DESC LIMIT 30`
  );
  res.json({ visits: rows });
});

app.get('/api/appointments', requireAdmin, async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT * FROM appointments ORDER BY created_at DESC LIMIT 50`
  );
  res.json({ appointments: rows });
});

initDb()
  .then(() => {
    app.listen(PORT, () => console.log(`Clinic server running on port ${PORT}`));
  })
  .catch((err) => {
    console.error('Database startup failed:', err);
    process.exit(1);
  });