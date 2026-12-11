// adminReportsRoute.js
const express = require('express');
const PDFDocument = require('pdfkit');
const { pool } = require('./db');

const router = express.Router();

function buildStudentWhere(q) {
  const clauses = [];
  const params = [];
  if (q.department) {
    params.push(q.department);
    clauses.push(`s.department = $${params.length}`);
  }
  if (q.course) {
    params.push(q.course);
    clauses.push(`s.course = $${params.length}`);
  }
  if (q.year_level) {
    params.push(q.year_level);
    clauses.push(`s.year_level = $${params.length}`);
  }
  return {
    whereSql: clauses.length ? 'WHERE ' + clauses.join(' AND ') : '',
    params,
  };
}

function buildVisitDateWhere(q, startIndex = 1) {
  const clauses = [];
  const params = [];
  let idx = startIndex;

  if (q.period === 'today') {
    clauses.push(`DATE(v.logged_at) = CURRENT_DATE`);
  } else if (q.period === 'month') {
    clauses.push(`DATE_TRUNC('month', v.logged_at) = DATE_TRUNC('month', CURRENT_DATE)`);
  } else if (q.period === 'year') {
    clauses.push(`DATE_TRUNC('year', v.logged_at) = DATE_TRUNC('year', CURRENT_DATE)`);
  }

  if (q.from) {
    params.push(q.from);
    clauses.push(`DATE(v.logged_at) >= $${idx++}`);
  }
  if (q.to) {
    params.push(q.to);
    clauses.push(`DATE(v.logged_at) <= $${idx++}`);
  }
  return { clauses, params };
}

async function getReferenceCounts(refDateStr) {
  const ref = refDateStr || new Date().toISOString().slice(0, 10);
  const { rows } = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE DATE(logged_at) = $1::date) AS day_count,
       COUNT(*) FILTER (WHERE DATE_TRUNC('month', logged_at) = DATE_TRUNC('month', $1::date)) AS month_count,
       COUNT(*) FILTER (WHERE DATE_TRUNC('year', logged_at) = DATE_TRUNC('year', $1::date)) AS year_count
     FROM visits`,
    [ref]
  );
  return { ref, ...rows[0] };
}

function startPdf(res, filename, title, counts) {
  const doc = new PDFDocument({ size: 'LETTER', margin: 40 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  doc.pipe(res);

  doc.font('Helvetica-Bold').fontSize(13).text('UNIVERSITY OF BOHOL — MEDICAL CLINIC', { align: 'center' });
  doc.font('Helvetica').fontSize(9).text('Ma. Clara St., Tagbilaran City, Bohol', { align: 'center' });
  doc.moveDown(0.3);
  doc.font('Helvetica-Bold').fontSize(11).text(title, { align: 'center' });
  doc.font('Helvetica').fontSize(8.5).fillColor('#475569').text(
    `Reference Date (${counts.ref}): Day Visits = ${counts.day_count} | Month Visits = ${counts.month_count} | Year Visits = ${counts.year_count}`,
    { align: 'center' }
  );
  doc.fillColor('#000000').moveDown(0.8);
  return doc;
}

router.get('/api/admin/reports/student-list', async (req, res) => {
  try {
    const { whereSql, params } = buildStudentWhere(req.query);
    const counts = await getReferenceCounts(req.query.ref_date);
    const { rows } = await pool.query(
      `SELECT s.*, COUNT(v.id) AS visit_count, MAX(v.logged_at) AS last_visit
       FROM students s
       LEFT JOIN visits v ON v.student_id = s.id
       ${whereSql}
       GROUP BY s.id
       ORDER BY COALESCE(s.course, 'Unassigned'), COALESCE(s.year_level, 'Unassigned'), s.full_name`,
      params
    );

    const doc = startPdf(res, 'UOB-Student-List-Report.pdf', 'STUDENT LIST & VISIT SUMMARY REPORT', counts);
    if (!rows.length) {
      doc.fontSize(10).text('No students matched the selected filters.');
      return doc.end();
    }

    let currentGroup = '';
    for (const s of rows) {
      const grp = `${s.course || 'Unassigned Course'} — ${s.year_level || 'All Years'}`;
      if (grp !== currentGroup) {
        currentGroup = grp;
        doc.moveDown(0.5);
        doc.font('Helvetica-Bold').fontSize(10).fillColor('#14367d').text(grp);
        doc.fillColor('#000000');
      }
      const last = s.last_visit ? new Date(s.last_visit).toLocaleDateString() : 'Never';
      doc.font('Helvetica').fontSize(8.5).text(
        `• ${s.student_no || 'No ID'} | ${s.full_name} | Dept: ${s.department || '—'} | RFID: ${s.rfid || 'None'} | Visits: ${s.visit_count} | Last: ${last}`
      );
    }
    doc.end();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to generate Student List PDF.' });
  }
});

router.get('/api/admin/reports/visit-records', async (req, res) => {
  try {
    const { whereSql, params } = buildStudentWhere(req.query);
    const datePart = buildVisitDateWhere(req.query, params.length + 1);
    const allClauses = [];
    if (whereSql) allClauses.push(whereSql.replace(/^WHERE\s+/i, ''));
    allClauses.push(...datePart.clauses);
    const finalWhere = allClauses.length ? 'WHERE ' + allClauses.join(' AND ') : '';

    const counts = await getReferenceCounts(req.query.ref_date);
    const { rows } = await pool.query(
      `SELECT v.logged_at, v.purpose, v.reason, v.method, s.student_no, s.full_name, s.course, s.year_level
       FROM visits v
       JOIN students s ON s.id = v.student_id
       ${finalWhere}
       ORDER BY COALESCE(s.course, 'Unassigned'), COALESCE(s.year_level, 'Unassigned'), v.logged_at DESC`,
      [...params, ...datePart.params]
    );

    const doc = startPdf(res, 'UOB-Clinic-Visit-Records.pdf', 'CLINIC VISIT RECORDS REPORT', counts);
    if (!rows.length) {
      doc.fontSize(10).text('No clinic visit records matched the selected filters.');
      return doc.end();
    }

    let currentGroup = '';
    for (const r of rows) {
      const grp = `${r.course || 'Unassigned Course'} — ${r.year_level || 'All Years'}`;
      if (grp !== currentGroup) {
        currentGroup = grp;
        doc.moveDown(0.5);
        doc.font('Helvetica-Bold').fontSize(10).fillColor('#14367d').text(grp);
        doc.fillColor('#000000');
      }
      doc.font('Helvetica').fontSize(8.5).text(
        `• ${new Date(r.logged_at).toLocaleString()} | ${r.student_no || 'No ID'} — ${r.full_name} | Purpose: ${r.purpose || 'Consultation'} | Remarks: ${r.reason || '—'}`
      );
    }
    doc.end();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to generate Clinic Visit Records PDF.' });
  }
});

router.get('/api/admin/reports/student-forms', async (req, res) => {
  try {
    const { whereSql, params } = buildStudentWhere(req.query);
    const counts = await getReferenceCounts(req.query.ref_date);
    const { rows: students } = await pool.query(
      `SELECT * FROM students s ${whereSql} ORDER BY COALESCE(s.course, 'Unassigned'), s.full_name LIMIT 100`,
      params
    );

    const doc = startPdf(res, 'UOB-Student-Record-Forms.pdf', 'INDIVIDUAL STUDENT CLINIC RECORD FORMS', counts);
    if (!students.length) {
      doc.fontSize(10).text('No students matched the selected filters.');
      return doc.end();
    }

    for (let i = 0; i < students.length; i++) {
      const s = students[i];
      if (i > 0) doc.addPage();
      doc.font('Helvetica-Bold').fontSize(11).fillColor('#14367d').text(`STUDENT CLINIC RECORD: ${s.full_name}`);
      doc.fillColor('#000000').font('Helvetica').fontSize(9.5);
      doc.text(`Student ID: ${s.student_no || '—'}   |   RFID: ${s.rfid || 'None'}`);
      doc.text(`Department: ${s.department || '—'}   |   Course: ${s.course || '—'}   |   Year Level: ${s.year_level || '—'}`);
      doc.moveDown(0.6);
      doc.font('Helvetica-Bold').fontSize(10).text('Visit History:');

      const { rows: visits } = await pool.query(
        'SELECT * FROM visits WHERE student_id = $1 ORDER BY logged_at DESC',
        [s.id]
      );
      if (!visits.length) {
        doc.font('Helvetica').fontSize(9).text('No recorded clinic visits.');
      } else {
        for (const v of visits) {
          doc.font('Helvetica').fontSize(8.5).text(
            `• ${new Date(v.logged_at).toLocaleString()} — [${v.purpose || 'Consultation'}] ${v.reason || 'No remarks'} (${v.method})`
          );
        }
      }
    }
    doc.end();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to generate Student Record Forms PDF.' });
  }
});

module.exports = router;