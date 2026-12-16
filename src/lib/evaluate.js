const Employee = require('../models/Employee');
const Report = require('../models/Report');
const Setting = require('../models/Setting');

/**
 * Joins one stored day of Hubstaff data to the permanent employee list and
 * works out who breaches the thresholds.
 *
 * A person is flagged when activity < activityThreshold OR hours < hoursThreshold.
 * A flagged person is only "sendable" when they are not excluded and have an email.
 *
 * Pass a date (YYYY-MM-DD) to look at an older day; without one you get the
 * most recent day uploaded.
 */
async function buildDashboard(date) {
  const [report, employees, settings, dates] = await Promise.all([
    date ? Report.findOne({ reportDate: date }).lean() : Report.findOne().sort({ reportDate: -1 }).lean(),
    Employee.find().sort({ name: 1 }).lean(),
    Setting.load(),
    Report.find().select('reportDate').sort({ reportDate: -1 }).lean(),
  ]);

  const byName = new Map(employees.map((e) => [e.lookupName, e]));
  const thresholds = {
    activityThreshold: settings.activityThreshold,
    hoursThreshold: settings.hoursThreshold,
    ccEmails: settings.ccEmails || '',
  };
  const templates = settings.templates && settings.templates.toObject
    ? settings.templates.toObject()
    : settings.templates;

  const rows = (report?.rows || []).map((r) => {
    const emp = byName.get(r.name.trim().toLowerCase()) || null;
    const lowActivity = r.activity < thresholds.activityThreshold;
    const lowHours = r.hours < thresholds.hoursThreshold;
    const flagged = lowActivity || lowHours;

    // Three switches: the master one, plus one per kind of email.
    const exclude = emp ? Boolean(emp.exclude) : false;
    const excludeActivity = exclude || (emp ? Boolean(emp.excludeActivity) : false);
    const excludeHours = exclude || (emp ? Boolean(emp.excludeHours) : false);
    const email = emp ? emp.email : '';

    // What is left to write about once the exclusions are applied. Someone who
    // is low on both but skipped for efficiency still gets the hours email.
    const mailActivity = lowActivity && !excludeActivity;
    const mailHours = lowHours && !excludeHours;
    const reason = mailActivity && mailHours ? 'both' : mailActivity ? 'activity' : mailHours ? 'hours' : null;

    // What they were flagged for, before exclusions — used for the dashboard.
    const flagReason = lowActivity && lowHours ? 'both' : lowActivity ? 'activity' : lowHours ? 'hours' : null;
    // Below standard, but every applicable email is switched off for them.
    const suppressed = flagged && !reason;
    const goodEmail = isEmail(email);

    // Older rows were saved before the two mails were tracked separately, so
    // fall back to the single flag rather than offering to re-send.
    const activityMailSent = Boolean(r.activityMailSent || (r.mailSent && r.activityMailSent === undefined));
    const hoursMailSent = Boolean(r.hoursMailSent || (r.mailSent && r.hoursMailSent === undefined));

    return {
      name: r.name,
      // The team-list spelling wins for the greeting; the Hubstaff row name is
      // only used for matching.
      displayName: emp ? emp.name : r.name,
      timeText: r.timeText,
      hours: r.hours,
      activity: r.activity,
      email,
      exclude,
      excludeActivity: emp ? Boolean(emp.excludeActivity) : false,
      excludeHours: emp ? Boolean(emp.excludeHours) : false,
      employeeId: emp ? String(emp._id) : null,
      known: Boolean(emp),
      lowActivity,
      lowHours,
      flagged,
      flagReason,
      suppressed,
      // Whether each kind of email was silenced for someone who would otherwise
      // have received it — this is what the "Skipped" chips read from.
      skippedActivity: lowActivity && excludeActivity,
      skippedHours: lowHours && excludeHours,
      reason,

      // ---- the two mails, tracked one by one ----
      needsActivityMail: mailActivity,
      needsHoursMail: mailHours,
      sendableActivity: mailActivity && goodEmail && !r.activityMailClaim,
      sendableHours: mailHours && goodEmail && !r.hoursMailClaim,
      pendingActivity: mailActivity && goodEmail && !activityMailSent && !r.activityMailClaim,
      pendingHours: mailHours && goodEmail && !hoursMailSent && !r.hoursMailClaim,
      activityMailSent,
      activityMailSentAt: r.activityMailSentAt || null,
      activityMailError: r.activityMailClaim ? 'Pending delivery verification — contact IT before retrying' : r.activityMailError || '',
      hoursMailSent,
      hoursMailSentAt: r.hoursMailSentAt || null,
      hoursMailError: r.hoursMailClaim ? 'Pending delivery verification — contact IT before retrying' : r.hoursMailError || '',

      sendable: Boolean(reason) && goodEmail,
      missingEmail: Boolean(reason) && !goodEmail,
      mailSent: Boolean(r.mailSent),
      mailSentAt: r.mailSentAt || null,
      mailError: r.mailError || '',
    };
  });

  return {
    report: report
      ? {
          reportDate: report.reportDate,
          sourceFile: report.sourceFile,
          uploadedAt: report.uploadedAt,
          id: String(report._id),
        }
      : null,
    availableDates: dates.map((d) => d.reportDate),
    thresholds,
    templates,
    rows,
    summary: {
      members: rows.length,
      flagged: rows.filter((r) => r.flagged).length,
      sendable: rows.filter((r) => r.sendable).length,
      // Below standard, but nothing left to send once the switches are applied.
      excluded: rows.filter((r) => r.suppressed).length,
      // Below standard on both, silenced for one kind only — still emailed.
      partlyExcluded: rows.filter((r) => !r.suppressed && (r.skippedActivity || r.skippedHours)).length,
      missingEmail: rows.filter((r) => r.missingEmail).length,
      alreadySent: rows.filter((r) => r.flagged && r.mailSent).length,

      // The two queues, counted on their own — this is what the two send
      // buttons show.
      activityDue: rows.filter((r) => r.sendableActivity).length,
      activityPending: rows.filter((r) => r.pendingActivity).length,
      activitySent: rows.filter((r) => r.needsActivityMail && r.activityMailSent).length,
      hoursDue: rows.filter((r) => r.sendableHours).length,
      hoursPending: rows.filter((r) => r.pendingHours).length,
      hoursSent: rows.filter((r) => r.needsHoursMail && r.hoursMailSent).length,
    },
  };
}

/** One line per stored day, newest first — the History tab. */
async function buildHistory({ limit = 90 } = {}) {
  const [reports, employees, settings] = await Promise.all([
    Report.find().sort({ reportDate: -1 }).limit(limit).lean(),
    Employee.find().select('lookupName exclude').lean(),
    Setting.load(),
  ]);

  const excluded = new Set(employees.filter((e) => e.exclude).map((e) => e.lookupName));

  const days = reports.map((rep) => {
    // Skipped people are left out of the averages so a tracker row like "HR"
    // cannot drag the team numbers down.
    const counted = rep.rows.filter((r) => !excluded.has(r.name.trim().toLowerCase()));
    const flagged = counted.filter(
      (r) => r.activity < settings.activityThreshold || r.hours < settings.hoursThreshold
    );
    return {
      reportDate: rep.reportDate,
      uploadedAt: rep.uploadedAt,
      sourceFile: rep.sourceFile,
      members: counted.length,
      flagged: flagged.length,
      emailed: rep.rows.filter((r) => r.mailSent).length,
      avgActivity: avg(counted.map((r) => r.activity)),
      avgHours: avg(counted.map((r) => r.hours)),
      totalHours: round(counted.reduce((s, r) => s + r.hours, 0), 2),
    };
  });

  return {
    days,
    thresholds: { activityThreshold: settings.activityThreshold, hoursThreshold: settings.hoursThreshold },
  };
}

/** Everything stored for one person, oldest first — the trend view. */
async function buildMemberHistory(name, { limit = 90 } = {}) {
  const key = String(name || '').trim().toLowerCase();
  const [reports, settings] = await Promise.all([
    Report.find({ 'rows.name': new RegExp(`^${escapeRegex(name)}$`, 'i') })
      .sort({ reportDate: -1 })
      .limit(limit)
      .lean(),
    Setting.load(),
  ]);

  const points = reports
    .map((rep) => {
      const row = rep.rows.find((r) => r.name.trim().toLowerCase() === key);
      if (!row) return null;
      return {
        reportDate: rep.reportDate,
        hours: row.hours,
        timeText: row.timeText,
        activity: row.activity,
        mailSent: Boolean(row.mailSent),
        mailSentAt: row.mailSentAt || null,
        flagged: row.activity < settings.activityThreshold || row.hours < settings.hoursThreshold,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.reportDate.localeCompare(b.reportDate));

  return {
    name,
    points,
    thresholds: { activityThreshold: settings.activityThreshold, hoursThreshold: settings.hoursThreshold },
    totals: {
      days: points.length,
      daysFlagged: points.filter((p) => p.flagged).length,
      emails: points.filter((p) => p.mailSent).length,
      avgActivity: avg(points.map((p) => p.activity)),
      avgHours: avg(points.map((p) => p.hours)),
    },
  };
}

function avg(list) {
  if (!list.length) return 0;
  return round(list.reduce((a, b) => a + b, 0) / list.length, 2);
}

function round(n, d) {
  const f = Math.pow(10, d);
  return Math.round(n * f) / f;
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isEmail(value) {
  return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(String(value || '').trim());
}

module.exports = { buildDashboard, buildHistory, buildMemberHistory, isEmail };
