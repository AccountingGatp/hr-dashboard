const nodemailer = require('nodemailer');

let transporter = null;

function smtpConfigured() {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

function getTransporter() {
  if (!smtpConfigured()) {
    throw new Error('SMTP details are missing from the server environment (SMTP_HOST, SMTP_USER, SMTP_PASS).');
  }
  if (!transporter) {
    const port = Number(process.env.SMTP_PORT || 465);
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      secure: String(process.env.SMTP_SECURE || (port === 465 ? 'true' : 'false')) === 'true',
      requireTLS: port !== 465,
      disableFileAccess: true,
      disableUrlAccess: true,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
  }
  return transporter;
}

async function verifySmtp() {
  try {
    await getTransporter().verify();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/* ------------------------------------------------------------------ */
/* templates                                                           */
/* ------------------------------------------------------------------ */

function prettyDate(iso) {
  if (!iso) return '';
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** Tidies a name into something you can safely put after "Dear". */
function cleanName(name) {
  return String(name || '')
    .replace(/\s+/g, ' ')
    .trim()
    // Lowercase names are capitalized without changing existing uppercase letters.
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

function firstNameOf(name) {
  return cleanName(name).split(' ')[0] || cleanName(name);
}

function fill(text, values) {
  return String(text || '').replace(/\{(\w+)\}/g, (whole, key) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : whole
  );
}

/**
 * Builds the email for one person from the stored templates.
 *
 * reason: 'activity' | 'hours' — the kind of mail. There is no combined mail;
 *         a person below standard on both gets one of each, built by two
 *         separate calls, so neither mail mentions the other subject.
 * templates: the `templates` object from the settings document
 * name: the display name — the team-list spelling wins over the Hubstaff row,
 *       so "Dear ..." always reads the way HR typed it.
 */
function buildEmail({
  name,
  activity,
  hours,
  timeText,
  reason,
  activityThreshold,
  hoursThreshold,
  reportDate,
  templates,
}) {
  const kind = reason === 'hours' ? 'hours' : 'activity';
  const template = (templates && templates[kind]) || {};
  if (!template.subject && !template.body) {
    throw new Error(`No "${kind}" template is saved — open the Rules & email tab and check it.`);
  }
  const display = cleanName(name);

  const values = {
    name: display,
    firstName: firstNameOf(name),
    activity: activity ?? 'Not available',
    time: timeText,
    hours: hours === undefined || hours === null ? '' : Math.round(Number(hours) * 100) / 100,
    activityStandard: activityThreshold,
    hoursStandard: hoursThreshold,
    date: prettyDate(reportDate),
  };

  const subject = fill(template.subject, values).trim();
  const text = fill(template.body || '', values).replace(/\r\n/g, '\n').trim();

  // Blank lines separate paragraphs; single newlines are line breaks inside one.
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#1a1a1a">
  ${text
    .split(/\n\s*\n/)
    .map((para) => `<p>${escapeHtml(para).replace(/\n/g, '<br/>')}</p>`)
    .join('\n  ')}
</div>`;

  return { subject, text, html };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function sendEmail({ to, cc, subject, text, html }) {
  if (!subject) throw new Error('The email subject is empty — check the template on the Rules & email tab.');
  if (!text) throw new Error('The email body is empty — check the template on the Rules & email tab.');
  const from = process.env.MAIL_FROM || process.env.SMTP_USER;
  const info = await getTransporter().sendMail({ from, to, cc: cc || undefined, subject, text, html });
  if (!Array.isArray(info.accepted) || !info.accepted.some((address) => String(address).toLowerCase() === String(to).toLowerCase())) {
    throw Object.assign(new Error('The intended recipient was not accepted by SMTP.'), { code: info.accepted?.length ? 'EPARTIAL' : 'EENVELOPE' });
  }
  return {messageId:info.messageId,accepted:info.accepted||[],rejected:info.rejected||[]};
}

module.exports = { buildEmail, sendEmail, verifySmtp, smtpConfigured, prettyDate, cleanName };
