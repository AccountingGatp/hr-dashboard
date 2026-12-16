const Report = require('../models/Report');
const conflict = (message) => Object.assign(new Error(message), {status:409});
const noClaims = { $not: { $elemMatch: { $or: [
  {activityMailClaim: {$exists:true,$nin:['',null]}}, {hoursMailClaim: {$exists:true,$nin:['',null]}}
] } } };
async function saveReport(reportDate, sourceFile, newRows) {
  const previous = await Report.findOne({reportDate}).lean();
  if (previous?.rows.some((r) => r.activityMailClaim || r.hoursMailClaim)) {
    throw conflict('A mail is in progress or requires IT verification for ' + reportDate + '. Previously saved dates were retained.');
  }
  const oldByName = new Map((previous?.rows || []).map((r) => [r.name.trim().toLowerCase(), r]));
  const rows = newRows.map((r) => {
    const old = oldByName.get(r.name.trim().toLowerCase());
    const row = { name: r.name, timeText: r.timeText, hours: r.hours, activity: r.activity };
    if (old) for (const key of ['mailSent','mailSentAt','mailError','activityMailSent','activityMailSentAt','activityMailError','hoursMailSent','hoursMailSentAt','hoursMailError']) {
      if (old[key] !== undefined) row[key] = old[key];
    }
    if (old?.mailSent && old.activityMailSent === undefined) row.activityMailSent = true;
    if (old?.mailSent && old.hoursMailSent === undefined) row.hoursMailSent = true;
    return row;
  });
  // Refuse to silently drop already-sent rows; deliberate deletion is a separate action.
  const newNames = new Set(rows.map(r => r.name.trim().toLowerCase()));
  if (previous?.rows.some(r => (r.mailSent || r.activityMailSent || r.hoursMailSent) && !newNames.has(r.name.trim().toLowerCase()))) {
    throw conflict('The replacement for ' + reportDate + ' omits a person already emailed. Upload the complete corrected report to preserve delivery history.');
  }
  const changes = {reportDate, sourceFile, rows, uploadedAt: new Date()};
  if (previous) {
    const result = await Report.updateOne({_id: previous._id, updatedAt: previous.updatedAt || null, rows: noClaims}, {$set:changes});
    if (!result.matchedCount) throw conflict('Report changed while uploading. Refresh and retry.');
    return true;
  }
  await Report.create(changes);
  return false;
}
module.exports = {saveReport, noClaims};
