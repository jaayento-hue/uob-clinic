// healthRecordRoute.js
const express = require('express');
const PDFDocument = require('pdfkit');
const router = express.Router();

const REQUIRED_FIELDS = [
  'familyName',
  'firstName',
  'middleName',
  'dob',
  'sex',
  'phone',
  'course',
  'idNo',
  'placeOfBirth',
  'homeAddress',
  'parentsGuardians',
  'parentsAddress',
  'emergencyPerson',
  'emergencyAddressPhone',
];

function computeAge(dobStr) {
  const dob = new Date(dobStr);
  if (Number.isNaN(dob.getTime())) return null;
  const today = new Date();
  let age = today.getFullYear() - dob.getFullYear();
  const m = today.getMonth() - dob.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) age--;
  return age >= 0 ? age : null;
}

router.post('/api/health-record-pdf', (req, res) => {
  const d = req.body || {};

  for (const field of REQUIRED_FIELDS) {
    if (!String(d[field] || '').trim()) {
      return res.status(400).json({ error: `Missing required field: ${field}` });
    }
  }

  const age = computeAge(d.dob);
  if (age === null) {
    return res.status(400).json({ error: 'Invalid date of birth.' });
  }

  // Long Bond Paper: 8.5 in x 13 in = 612 x 936 pts (strictly 1 page)
  const doc = new PDFDocument({
    size: [612, 936],
    margins: { top: 28, bottom: 24, left: 36, right: 36 },
    autoFirstPage: true,
  });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader(
    'Content-Disposition',
    'attachment; filename="UOB-Student-Health-Record.pdf"'
  );
  doc.pipe(res);

  const L = 36;
  const R = 576;
  const W = R - L;

  const line = (x1, y, x2, color = '#666666') => {
    doc.save().strokeColor(color).lineWidth(0.7).moveTo(x1, y).lineTo(x2, y).stroke().restore();
  };

  const txt = (str, x, y, opts = {}) => {
    doc.text(String(str ?? ''), x, y, { lineBreak: false, ...opts });
  };

  // School Header
  doc.font('Helvetica-Bold').fontSize(12);
  txt('UNIVERSITY OF BOHOL', L, 28, { width: W, align: 'center' });
  doc.font('Helvetica').fontSize(9);
  txt('Ma. Clara St., Tagbilaran City, Bohol', L, 43, { width: W, align: 'center' });
  doc.font('Helvetica-Bold').fontSize(10);
  txt('MEDICAL CLINIC', L, 57, { width: W, align: 'center' });
  doc.fontSize(11.5);
  txt('STUDENT HEALTH RECORD', L, 74, { width: W, align: 'center' });

  // Student Details (Filled from form; nothing saved on server)
  doc.font('Helvetica').fontSize(8.5);
  txt('Name:', L, 98);
  doc.font('Helvetica-Bold');
  txt(d.familyName.trim().toUpperCase(), L + 40, 97);
  txt(d.firstName.trim().toUpperCase(), L + 165, 97);
  txt(d.middleName.trim().toUpperCase(), L + 295, 97);
  line(L + 36, 108, L + 405);
  doc.font('Helvetica').fontSize(7);
  txt('Family Name', L + 65, 110);
  txt('First Name', L + 195, 110);
  txt('Middle Name', L + 315, 110);

  doc.font('Helvetica').fontSize(8.5);
  txt('Age:', L + 415, 98);
  doc.font('Helvetica-Bold').text(String(age), L + 440, 97, { lineBreak: false });
  line(L + 436, 108, L + 472);

  doc.font('Helvetica');
  txt('Sex:', L + 480, 98);
  doc.font('Helvetica-Bold').text(d.sex.trim(), L + 503, 97, { lineBreak: false });
  line(L + 500, 108, R);

  // Row 2: Telephone, Course, ID No.
  doc.font('Helvetica').fontSize(8.5);
  txt('Telephone/Cellphone #:', L, 126);
  doc.font('Helvetica-Bold').text(d.phone.trim(), L + 103, 125, { lineBreak: false });
  line(L + 100, 136, L + 235);

  doc.font('Helvetica');
  txt('Course:', L + 243, 126);
  doc.font('Helvetica-Bold').text(d.course.trim(), L + 280, 125, { lineBreak: false });
  line(L + 277, 136, L + 420);

  doc.font('Helvetica');
  txt('ID No.:', L + 428, 126);
  doc.font('Helvetica-Bold').text(d.idNo.trim(), L + 462, 125, { lineBreak: false });
  line(L + 459, 136, R);

  // Row 3: Date of Birth, Place of Birth
  doc.font('Helvetica');
  txt('Date of Birth:', L, 148);
  doc.font('Helvetica-Bold').text(d.dob.trim(), L + 60, 147, { lineBreak: false });
  line(L + 57, 158, L + 225);

  doc.font('Helvetica');
  txt('Place of Birth:', L + 235, 148);
  doc.font('Helvetica-Bold').text(d.placeOfBirth.trim(), L + 298, 147, { lineBreak: false });
  line(L + 295, 158, R);

  // Row 4: Home Address
  doc.font('Helvetica');
  txt('Home Address:', L, 170);
  doc.font('Helvetica-Bold').text(d.homeAddress.trim(), L + 68, 169, { lineBreak: false });
  line(L + 65, 180, R);

  // Row 5: Parents/Guardians & Address
  doc.font('Helvetica');
  txt('Parents/Guardians:', L, 192);
  doc.font('Helvetica-Bold').text(d.parentsGuardians.trim(), L + 85, 191, { lineBreak: false });
  line(L + 82, 202, L + 295);

  doc.font('Helvetica');
  txt('Address:', L + 303, 192);
  doc.font('Helvetica-Bold').text(d.parentsAddress.trim(), L + 344, 191, { lineBreak: false });
  line(L + 341, 202, R);

  // Row 6: Person to notify in case of emergency
  doc.font('Helvetica');
  txt('Person to notify in case of emergency:', L, 214);
  doc.font('Helvetica-Bold').text(d.emergencyPerson.trim(), L + 162, 213, { lineBreak: false });
  line(L + 159, 224, R);

  // Row 7: Address and Telephone Number
  doc.font('Helvetica');
  txt('Address and Telephone Number:', L, 236);
  doc.font('Helvetica-Bold').text(d.emergencyAddressPhone.trim(), L + 138, 235, { lineBreak: false });
  line(L + 135, 246, R);

  // Divider before Clinic/Doctor section (left blank for clinic to fill by hand)
  line(L, 260, R, '#000000');

  doc.font('Helvetica-Bold').fontSize(8.5);
  txt('Heredofamilial Diseases:', L, 270);
  doc.font('Helvetica');
  txt('Asthma, Hypertension, Diabetes, Cancer, Bleeding Disorders,', L + 106, 270);
  txt('Epilepsy, Tuberculosis, Nervous/Mental disorders, Others specify:', L, 284);
  line(L + 265, 294, R);

  doc.font('Helvetica-Bold');
  txt('Past Medical History:', L, 308);
  doc.font('Helvetica');
  txt('Past illness: Measles, Mumps, Diphtheria, Chicken pox, Typhoid fever, Dengue fever', L, 322);
  txt('Others, specify:', L, 336);
  line(L + 68, 346, R);

  txt('Immunization: BCG _____  DPT _____  OPV _____  Measles _____  Tetanus _____  Hepatitis B _____', L, 354);
  txt('Rabies _____  Others, specify:', L + 58, 369);
  line(L + 185, 379, R);

  txt('Previous Hospitalization/Operation/injuries (if any):', L, 387);
  line(L + 215, 397, R);

  txt('Food allergies:', L, 405);
  line(L + 62, 415, L + 285);
  txt('Drug allergies:', L + 295, 405);
  line(L + 357, 415, R);

  txt('Smoking:', L, 423);
  line(L + 42, 433, L + 175);
  txt('Alcohol:', L + 188, 423);
  line(L + 225, 433, L + 365);
  txt('Drugs:', L + 378, 423);
  line(L + 410, 433, R);

  txt('OB history:  G ______   P ______      Menarche:', L, 441);
  line(L + 205, 451, L + 345);

  // Two-column YES / NO Medical Checklist Table
  const tableTop = 466;
  const rowH = 22;
  const leftConditions = [
    'EYE/EAR/NOSE/THROAT PROBLEM',
    'HYPERTENSION',
    'BRONCHIAL ASTHMA',
    'TUBERCULOSIS',
    'OTHER LUNG DISEASES',
    'RHEUMATIC FEVER',
    'DIABETES MELLITUS',
    'ENDOCRINE PROBLEM',
    'MENTAL DISORDER',
    'HEAD OR NECK INJURY',
  ];
  const rightConditions = [
    'HERNIA',
    'STOMACH PAIN/ULCER',
    'OTHER ABDOMINAL TROUBLE',
    'KIDNEY/BLADDER TROUBLE',
    'SEXUALLY TRANSMITTED DISEASES',
    'CHRONIC COUGH',
    'FAINTING/SYNCOPE',
    'SEIZURE',
    'JAUNDICE',
    'EDEMA',
  ];

  const halfW = W / 2; // 270
  const condW = 204;
  const ynW = 33;
  const totalRows = leftConditions.length + 1; // +1 for header row
  const tableBottom = tableTop + totalRows * rowH;

  doc.save().strokeColor('#333333').lineWidth(0.7);
  // Outer rectangle & horizontal rows
  doc.rect(L, tableTop, W, totalRows * rowH).stroke();
  for (let r = 1; r < totalRows; r++) {
    const y = tableTop + r * rowH;
    doc.moveTo(L, y).lineTo(R, y).stroke();
  }
  // Vertical dividers
  const cols = [
    L + condW,
    L + condW + ynW,
    L + halfW,
    L + halfW + condW,
    L + halfW + condW + ynW,
  ];
  for (const cx of cols) {
    doc.moveTo(cx, tableTop).lineTo(cx, tableBottom).stroke();
  }
  doc.restore();

  doc.font('Helvetica-Bold').fontSize(8);
  txt('YES', L + condW, tableTop + 7, { width: ynW, align: 'center' });
  txt('NO', L + condW + ynW, tableTop + 7, { width: ynW, align: 'center' });
  txt('YES', L + halfW + condW, tableTop + 7, { width: ynW, align: 'center' });
  txt('NO', L + halfW + condW + ynW, tableTop + 7, { width: ynW, align: 'center' });

  doc.font('Helvetica').fontSize(7.5);
  for (let i = 0; i < leftConditions.length; i++) {
    const y = tableTop + (i + 1) * rowH + 7;
    txt(leftConditions[i], L + 6, y);
    txt(rightConditions[i], L + halfW + 6, y);
  }

  // Physician Remarks & Signatures
  doc.font('Helvetica-Bold').fontSize(8.5);
  txt('Physician Remarks / Findings:', L, tableBottom + 14);
  line(L + 135, tableBottom + 24, R);
  line(L, tableBottom + 44, R);
  line(L, tableBottom + 64, R);

  const sigY = 875;
  line(L, sigY, L + 200, '#000000');
  doc.font('Helvetica').fontSize(8);
  txt("Student's Signature / Date", L, sigY + 4, { width: 200, align: 'center' });

  line(R - 220, sigY, R, '#000000');
  txt("School Physician's Signature & License No.", R - 220, sigY + 4, { width: 220, align: 'center' });

  doc.end();
});

module.exports = router;