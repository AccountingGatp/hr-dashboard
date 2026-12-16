const crypto = require('crypto');
const Report = require('../models/Report');
const { sendEmail } = require('./mailer');

// SMTP and MongoDB cannot share a transaction. Claim before attempting delivery,
// persist each result immediately, and retain claims if delivery is uncertain.
async function deliverOne(report, target, cc, resend, expectedSentAt) {
  const { name, kind, email, subject, text, html } = target;
  const field = kind + 'Mail';
  const token = crypto.randomUUID();
  const row = { name, [field + 'Claim']: { $in: [null, ''] } };
  if (resend && target.sent) {
    const expected = expectedSentAt ? new Date(expectedSentAt) : null;
    if ((expected ? expected.toISOString() : null) !== (target.sentAt ? new Date(target.sentAt).toISOString() : null)) {
      return { status: 'skipped', error: 'Delivery status changed. Refresh and review again.' };
    }
    row[field + 'SentAt'] = expected;
  } else {
    row[field + 'Sent'] = { $ne: true };
    // A legacy sent flag without split fields must also prevent duplicate mail.
    row.$or = [{ mailSent: { $ne: true } }, { [field + 'Sent']: { $exists: true } }];
  }
  const filter = { _id: report.id, uploadedAt: report.uploadedAt, rows: { $elemMatch: row } };
  const claimed = await Report.updateOne(filter, { $set: { ['rows.$.' + field + 'Claim']: token } });
  if (!claimed.matchedCount) return { status: 'skipped', error: 'Already sent, modified, or being processed. Refresh to review.' };
  const claimFilter = { _id: report.id, rows: { $elemMatch: { name, [field + 'Claim']: token } } };
  try {
    await sendEmail({ to: email, cc, subject, text, html });
  } catch (err) {
    // SMTP 4xx/5xx responses or pre-connection rejection are known failures.
    // A socket failure may occur after the receiving server accepted the message.
    const knownFailure = Number(err.responseCode) >= 400 || ['EAUTH','EENVELOPE','EDNS','ECONNREFUSED'].includes(err.code);
    const error = knownFailure ? 'SMTP rejected delivery. Check email settings and retry.' : 'Delivery uncertain. Ask IT to check the sent mailbox before retrying.';
    await Report.updateOne(claimFilter, { $set: {
      ['rows.$.' + field + 'Error']: error,
      ...(knownFailure ? { ['rows.$.' + field + 'Claim']: '' } : {}),
    } });
    return { status: 'failed', error };
  }
  const now = new Date();
  const result = await Report.updateOne(claimFilter, { $set: {
    ['rows.$.' + field + 'Sent']: true, ['rows.$.' + field + 'SentAt']: now,
    ['rows.$.' + field + 'Error']: '', ['rows.$.' + field + 'Claim']: '',
    'rows.$.mailSent': true, 'rows.$.mailSentAt': now, 'rows.$.mailError': '',
  } });
  if (!result.matchedCount) return { status: 'failed', error: 'Delivery accepted, but cannot verify its stored status. Contact IT before retrying.' };
  return { status: 'sent' };
}
module.exports = { deliverOne };
