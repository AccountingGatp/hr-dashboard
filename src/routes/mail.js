const express = require('express');
const { deliverOne } = require('../lib/mailDelivery');
const { buildDashboard } = require('../lib/evaluate');
const { buildEmail, sendEmail, verifySmtp, smtpConfigured } = require('../lib/mailer');

const router = express.Router();

const KINDS = ['activity', 'hours'];

/**
 * The two mails are two separate queues.
 *
 *   kind=activity   the Low Efficiency mail
 *   kind=hours      the Working Hours Below Standard mail
 *
 * There is no combined mail. Someone below standard on both counts gets one of
 * each — two separate emails, each talking only about its own subject — and
 * each is tracked on its own, so sending the efficiency batch never marks the
 * hours mail as done.
 */

/** Build the list of (person, kind) mails that are outstanding. */
function collect({ rows, thresholds, templates, report }, { kind, names, resend }) {
  const wanted = KINDS.includes(kind) ? [kind] : KINDS;
  const only = Array.isArray(names) ? new Set(names.map((n) => String(n).toLowerCase())) : null;

  const out = [];
  for (const r of rows) {
    if (only && !only.has(r.name.toLowerCase())) continue;
    for (const k of wanted) {
      const sendable = k === 'activity' ? r.sendableActivity : r.sendableHours;
      const sent = k === 'activity' ? r.activityMailSent : r.hoursMailSent;
      if (!sendable) continue;
      if (sent && !resend) continue;
      out.push({
        name: r.name,
        displayName: r.displayName || r.name,
        email: r.email,
        kind: k,
        sent,
        sentAt: k === 'activity' ? r.activityMailSentAt : r.hoursMailSentAt,
        ...buildEmail({
          name: r.displayName || r.name,
          activity: r.activity,
          hours: r.hours,
          timeText: r.timeText,
          // Template chosen by kind. Never "both".
          reason: k,
          activityThreshold: thresholds.activityThreshold,
          hoursThreshold: thresholds.hoursThreshold,
          reportDate: report && report.reportDate,
          templates,
        }),
      });
    }
  }
  return out;
}

/** Exact text of every email that would go out, without sending anything. */
router.get('/preview', async (req, res, next) => {
  try {
    const dash = await buildDashboard(dateParam(req.query.date));
    const previews = collect(dash, {
      kind: req.query.kind,
      names: req.query.names ? String(req.query.names).split(',') : null,
      resend: String(req.query.resend || '') === '1',
    });
    res.json({
      previews,
      cc: dash.thresholds.ccEmails,
      kind: KINDS.includes(req.query.kind) ? req.query.kind : 'all',
    });
  } catch (err) {
    next(err);
  }
});

/** Check the Google app password / SMTP host actually work. */
router.get('/check', async (req, res) => {
  res.json(await verifySmtp());
});

/** Send one email to a chosen address so HR can see what it looks like. */
router.post('/test', async (req, res, next) => {
  try {
    const to = String(req.body.to || '').trim();
    if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(to)) return res.status(400).json({ error: 'Enter one valid email address to send the test to.' });
    const kind = KINDS.includes(req.body.kind) ? req.body.kind : 'activity';
    const { thresholds, templates, report } = await buildDashboard();
    const mail = buildEmail({
      name: 'Test User',
      activity: 34,
      hours: 8.19,
      timeText: '8:11:22',
      reason: kind,
      activityThreshold: thresholds.activityThreshold,
      hoursThreshold: thresholds.hoursThreshold,
      reportDate: (report && report.reportDate) || new Date().toISOString().slice(0, 10),
      templates,
    });
    await sendEmail({ to, subject: `[TEST] ${mail.subject}`, text: mail.text, html: mail.html });
    res.json({ ok: true, to, kind });
  } catch (err) {
    next(err);
  }
});

/**
 * Send one batch. Body:
 *   { kind: 'activity' | 'hours',   which mail to send (omit for both queues)
 *     names: ['Someone'],           optional — limit to these people
 *     resend: true,                 optional — send again even if already sent
 *     date: 'YYYY-MM-DD' }          optional — an older day
 */
router.post('/send', async (req, res, next) => {
  try {
    const kind = req.body.kind;
    if (kind !== undefined && kind !== null && !KINDS.includes(kind)) {
      return res.status(400).json({ error: 'Unknown mail type "' + kind + '".' });
    }
    if (req.body.names !== undefined && (!Array.isArray(req.body.names) || !req.body.names.length)) return res.status(400).json({error:'Select at least one person.'});
    const resend = req.body.resend === true;
    if (resend && (!kind || req.body.names?.length !== 1)) return res.status(400).json({error:'Review and resend only one specific reminder at a time.'});
    if (req.body.expectedSentAt && Number.isNaN(new Date(req.body.expectedSentAt).getTime())) return res.status(400).json({error:'Invalid previous send timestamp.'});
    const date = dateParam(req.body.date);
    const dash = await buildDashboard(date);
    if (!dash.report) return res.status(400).json({ error: 'Upload a Hubstaff report first.' });

    if (!smtpConfigured()) return res.status(503).json({error:'Email is not configured. Ask IT to set the SMTP variables.'});
    const targets = collect(dash, { kind, names: req.body.names, resend });

    if (!targets.length) {
      return res.json({ sent: [], failed: [], skipped: [], kind: kind || 'all', dashboard: dash });
    }

    if (targets.length > 4) return res.status(400).json({ error: 'Send a maximum of four emails per request. Refresh the dashboard and use the bulk send button.' });
    const sent = [], failed = [], skipped = [];
    for (const t of targets) {
      const result = await deliverOne(dash.report, t, dash.thresholds.ccEmails || undefined, resend, req.body.expectedSentAt);
      const entry = { name: t.name, email: t.email, kind: t.kind };
      if (result.status === 'sent') sent.push(entry);
      else if (result.status === 'skipped') skipped.push({ ...entry, error: result.error });
      else failed.push({ ...entry, error: result.error });
    }
    res.json({ sent, failed, skipped, kind: kind || 'all', dashboard: await buildDashboard(date) });
  } catch (err) {
    next(err);
  }
});

function dateParam(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) ? value : undefined;
}

module.exports = router;
