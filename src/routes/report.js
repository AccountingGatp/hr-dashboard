const express = require('express');
const multer = require('multer');

const Employee = require('../models/Employee');
const Report = require('../models/Report');
const Setting = require('../models/Setting');
const { parseDays, guessReportDate } = require('../lib/parse');
const { saveReport, noClaims } = require('../lib/saveReport');
const { buildDashboard, buildHistory, buildMemberHistory } = require('../lib/evaluate');

const router = express.Router();

// Vercel's filesystem is read-only. Parse the temporary in-memory upload.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024, files: 1, fields: 2 },
  fileFilter: (req, file, cb) => {
    if (/\.(csv|xlsx|xls)$/i.test(file.originalname)) return cb(null, true);
    cb(Object.assign(new Error('Upload the Hubstaff report as .csv, .xlsx or .xls.'), { status: 400 }));
  },
});

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** One day: rows, thresholds, who is flagged. ?date=YYYY-MM-DD for an older day. */
router.get('/dashboard', async (req, res, next) => {
  try {
    const date = DATE_RE.test(req.query.date || '') ? req.query.date : undefined;
    res.json(await buildDashboard(date));
  } catch (err) {
    next(err);
  }
});

/** Every stored day, newest first. */
router.get('/history', async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 90, 1), 400);
    res.json(await buildHistory({ limit }));
  } catch (err) {
    next(err);
  }
});

/** One person across every stored day. */
router.get('/member/:name/history', async (req, res, next) => {
  try {
    res.json(await buildMemberHistory(req.params.name));
  } catch (err) {
    next(err);
  }
});

/**
 * Upload a Hubstaff report. Saved under its own date, so history builds up.
 * Uploading the same date again replaces just that day.
 */
router.post('/upload', upload.single('file'), async (req, res, next) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a file first.' });
  try {
    // A file with a date column is split into a day per date, so a multi-day
    // export fills in history in one go.
    let parsed;
    try { parsed = parseDays(req.file.buffer, { minMembersPerDay: 1 }); }
    catch (err) { return res.status(400).json({ error: 'Invalid Hubstaff report: ' + err.message }); }
    const fallbackDate = DATE_RE.test(req.body.reportDate || '')
      ? req.body.reportDate
      : guessReportDate(req.file.originalname);

    const days = parsed.days.map((d) => ({
      reportDate: d.reportDate || fallbackDate,
      rows: d.rows,
    }));

    // Any name Hubstaff knows but we do not gets added to the team list with a
    // blank email so HR can fill it in.
    const existing = await Employee.find().select('lookupName').lean();
    const known = new Set(existing.map((e) => e.lookupName));
    const newNames = [];
    for (const day of days) {
      for (const row of day.rows) {
        const key = row.name.trim().toLowerCase();
        if (!known.has(key)) {
          known.add(key);
          newNames.push(row.name);
        }
      }
    }

    if (newNames.length) {
      await Employee.insertMany(
        newNames.map((name) => ({
          name,
          lookupName: name.trim().toLowerCase(),
          email: '',
          exclude: /^hr$/i.test(name.trim()),
        })),
        { ordered: false }
      ).catch(() => {});
    }

    const replacedDates = [];
    for (const day of days) {
      if (await saveReport(day.reportDate, req.file.originalname, day.rows)) replacedDates.push(day.reportDate);
    }

    // Show the newest day that was just loaded.
    const newest = days.map((d) => d.reportDate).sort().pop();
    const dashboard = await buildDashboard(newest);
    res.json({
      ...dashboard,
      addedMembers: newNames,
      savedDates: days.map((d) => d.reportDate).sort(),
      replacedExisting: replacedDates.includes(newest),
      replacedDates,
    });
  } catch (err) {
    next(err);
  }
});

/** Delete one stored day. */
router.delete('/report/:date', async (req, res, next) => {
  try {
    if (!DATE_RE.test(req.params.date)) return res.status(400).json({ error: 'Bad date.' });
    const result = await Report.deleteOne({ reportDate: req.params.date, rows: noClaims });
    if (!result.deletedCount && await Report.exists({ reportDate: req.params.date })) return res.status(409).json({ error: 'An email is in progress or needs IT verification. Report cannot be deleted yet.' });
    res.json(await buildDashboard());
  } catch (err) {
    next(err);
  }
});

/** Thresholds and CC list. */
router.patch('/settings', async (req, res, next) => {
  try {
    const settings = await Setting.load();
    if (req.body.activityThreshold !== undefined) {
      settings.activityThreshold = Math.max(0, Math.min(100, Number(req.body.activityThreshold) || 0));
    }
    if (req.body.hoursThreshold !== undefined) {
      settings.hoursThreshold = Math.max(0, Math.min(24, Number(req.body.hoursThreshold) || 0));
    }
    if (req.body.ccEmails !== undefined) settings.ccEmails = String(req.body.ccEmails).trim();
    await settings.save();
    const date = DATE_RE.test(req.body.date || '') ? req.body.date : undefined;
    res.json(await buildDashboard(date));
  } catch (err) {
    next(err);
  }
});

/** The placeholder list, shown as clickable chips in the editor. */
router.get('/templates', async (req, res, next) => {
  try {
    const settings = await Setting.load();
    res.json({
      templates: settings.templates,
      placeholders: Setting.PLACEHOLDERS,
      defaults: Setting.DEFAULT_TEMPLATES,
    });
  } catch (err) {
    next(err);
  }
});

/** Save an edited template. Body: { kind: 'activity'|'hours', subject, body } */
router.patch('/templates', async (req, res, next) => {
  try {
    const kind = String(req.body.kind || '');
    if (!Setting.KINDS.includes(kind)) {
      return res.status(400).json({ error: 'Unknown template.' });
    }
    const subject = String(req.body.subject || '').trim();
    const body = String(req.body.body || '').replace(/\r\n/g, '\n').trim();
    if (!subject) return res.status(400).json({ error: 'The subject cannot be empty.' });
    if (!body) return res.status(400).json({ error: 'The message cannot be empty.' });

    // Catch a mistyped placeholder before it goes out in a real email.
    const known = new Set(Setting.PLACEHOLDERS.map((p) => p.token.slice(1, -1)));
    const unknown = [...`${subject}\n${body}`.matchAll(/\{(\w+)\}/g)]
      .map((m) => m[1])
      .filter((k) => !known.has(k));
    if (unknown.length) {
      return res.status(400).json({
        error: `Not a real placeholder: {${[...new Set(unknown)].join('}, {')}}. Use the buttons above the box.`,
      });
    }

    const settings = await Setting.load();
    settings.templates[kind] = { subject, body };
    settings.markModified('templates');
    await settings.save();
    res.json({ templates: settings.templates });
  } catch (err) {
    next(err);
  }
});

/** Put one template back to the original wording. */
router.post('/templates/reset', async (req, res, next) => {
  try {
    const kind = String(req.body.kind || '');
    if (!Setting.KINDS.includes(kind)) {
      return res.status(400).json({ error: 'Unknown template.' });
    }
    const settings = await Setting.load();
    settings.templates[kind] = Setting.DEFAULT_TEMPLATES[kind];
    settings.markModified('templates');
    await settings.save();
    res.json({ templates: settings.templates });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
