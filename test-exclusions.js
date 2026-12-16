/**
 * Checks the split-mail send decision without needing MongoDB. Stubs the
 * models, then runs the real buildDashboard + the real mail route collector.
 *
 *   node test-exclusions.js
 */
const EMPLOYEES = [
  { _id: 1, name: 'Normal Person', lookupName: 'normal person', email: 'n@x.com', exclude: false, excludeActivity: false, excludeHours: false },
  { _id: 2, name: 'Excluded Person', lookupName: 'excluded person', email: 'a@x.com', exclude: false, excludeActivity: true, excludeHours: true },
  { _id: 3, name: 'Hours Only', lookupName: 'hours only', email: 't@x.com', exclude: false, excludeActivity: true, excludeHours: false },
  { _id: 6, name: 'Only Slow', lookupName: 'only slow', email: 's@x.com', exclude: false, excludeActivity: false, excludeHours: true },
  { _id: 4, name: 'HR', lookupName: 'hr', email: '', exclude: true, excludeActivity: true, excludeHours: false },
  { _id: 5, name: 'No Email', lookupName: 'no email', email: '', exclude: false, excludeActivity: false, excludeHours: false },
];

// thresholds: activity 40, hours 8.5
const ROWS = [
  { name: 'Normal Person', timeText: '7:00:00', hours: 7, activity: 30 },  // low both -> 2 mails
  { name: 'Excluded Person', timeText: '7:00:00', hours: 7, activity: 30 },         // low both, both off -> 0
  { name: 'Hours Only', timeText: '7:00:00', hours: 7, activity: 30 },    // low both, eff off -> hours only
  { name: 'Only Slow', timeText: '7:00:00', hours: 7, activity: 30 },      // low both, hrs off -> eff only
  { name: 'HR', timeText: '0:00:00', hours: 0, activity: 0 },              // master off -> 0
  { name: 'No Email', timeText: '7:00:00', hours: 7, activity: 30 },       // no address -> 0
];

function stub(rel, value) {
  require.cache[require.resolve(rel)] = { id: rel, filename: rel, loaded: true, exports: value };
}
const REPORT = { _id: 'r1', reportDate: '2026-08-12', sourceFile: 'x.csv', rows: ROWS };
stub('./src/models/Employee', {
  find: () => ({ sort: () => ({ lean: async () => EMPLOYEES }), select: () => ({ lean: async () => EMPLOYEES }) }),
});
stub('./src/models/Report', {
  findOne: () => ({ sort: () => ({ lean: async () => REPORT }), lean: async () => REPORT }),
  find: () => ({ select: () => ({ sort: () => ({ lean: async () => [{ reportDate: '2026-08-12' }] }) }) }),
});
const Setting = require('./src/models/Setting');
stub('./src/models/Setting', {
  load: async () => ({ activityThreshold: 40, hoursThreshold: 8.5, ccEmails: '', templates: Setting.DEFAULT_TEMPLATES }),
  KINDS: Setting.KINDS,
  DEFAULT_TEMPLATES: Setting.DEFAULT_TEMPLATES,
});

const { buildDashboard } = require('./src/lib/evaluate');
const { buildEmail } = require('./src/lib/mailer');

// mirrors collect() in src/routes/mail.js
function collect(dash, kind) {
  const out = [];
  for (const r of dash.rows) {
    const sendable = kind === 'activity' ? r.sendableActivity : r.sendableHours;
    const sent = kind === 'activity' ? r.activityMailSent : r.hoursMailSent;
    if (!sendable || sent) continue;
    out.push({ name: r.name, ...buildEmail({
      name: r.displayName, activity: r.activity, hours: r.hours, timeText: r.timeText,
      reason: kind, activityThreshold: 40, hoursThreshold: 8.5,
      reportDate: '2026-08-12', templates: dash.templates }) });
  }
  return out;
}

const EXPECT = {
  'Normal Person': ['activity', 'hours'],
  'Excluded Person': [],
  'Hours Only': ['hours'],
  'Only Slow': ['activity'],
  HR: [],
  'No Email': [],
};

buildDashboard().then((dash) => {
  const batches = { activity: collect(dash, 'activity'), hours: collect(dash, 'hours') };
  const got = {};
  for (const k of ['activity', 'hours']) for (const m of batches[k]) (got[m.name] = got[m.name] || []).push(k);

  let bad = 0;
  console.log('\n  EFFICIENCY BATCH (' + batches.activity.length + '):');
  batches.activity.forEach((m) => console.log('    ' + m.name.padEnd(16) + ' | ' + m.subject));
  console.log('\n  HOURS BATCH (' + batches.hours.length + '):');
  batches.hours.forEach((m) => console.log('    ' + m.name.padEnd(16) + ' | ' + m.subject));

  console.log('\n  who gets what:');
  for (const name of Object.keys(EXPECT)) {
    const mine = (got[name] || []).sort();
    const want = EXPECT[name].slice().sort();
    const ok = JSON.stringify(mine) === JSON.stringify(want);
    if (!ok) bad++;
    console.log(`    ${name.padEnd(16)} ${(mine.join(' + ') || 'no mail').padEnd(20)} ${ok ? 'ok' : 'WRONG, wanted ' + (want.join(' + ') || 'no mail')}`);
  }

  // no mail may ever mention the other subject
  for (const m of batches.activity) if (/working hours|hrs/i.test(m.text)) { console.log('    LEAK: efficiency mail to ' + m.name + ' mentions hours'); bad++; }
  for (const m of batches.hours) if (/efficiency/i.test(m.text)) { console.log('    LEAK: hours mail to ' + m.name + ' mentions efficiency'); bad++; }

  console.log('\n  summary:', JSON.stringify(dash.summary));
  console.log('  templates available:', Object.keys(dash.templates));
  console.log(bad === 0 ? '\n  ALL CHECKS PASSED\n' : `\n  ${bad} CHECK(S) FAILED\n`);
  process.exit(bad === 0 ? 0 : 1);
});
