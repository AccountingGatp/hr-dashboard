/**
 * Loads past days of time and activity into MongoDB from a Hubstaff export or
 * from HubStaffBudgetReport.xlsx.
 *
 *   node import-history.js HubStaffBudgetReport.xlsx
 *   node import-history.js HubStaffBudgetReport.xlsx --overwrite
 *   node import-history.js some-export.csv
 *
 * Existing days are left alone unless --overwrite is passed, so a day HR has
 * already sent emails for never loses its "emailed" marks by accident.
 *
 * Days are read from any sheet holding a member column, a time column and a
 * date column. For the budget workbook that means:
 *   Eficienty     one row per member per day  (Nov 2025 onwards)
 *   TimeActivity  one row per project per member per day (Sep 2025)
 * A day needs at least 5 people to count — a log with a filled-down date
 * column otherwise produces one bogus day per row.
 */
require('dotenv').config();

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const Employee = require('./src/models/Employee');
const Report = require('./src/models/Report');
const { saveReport } = require('./src/lib/saveReport');
const { parseDays } = require('./src/lib/parse');

const args = process.argv.slice(2);
const overwrite = args.includes('--overwrite');
const fileArg = args.find((a) => !a.startsWith('--'));
const MIN_MEMBERS = 5;

// Sheets worth reading, and how a repeated name inside one day should be treated.
const SHEETS = [
  { sheet: 'Eficienty', onDuplicate: 'first', note: 'one row per member per day' },
  { sheet: 'TimeActivity', onDuplicate: 'sum', note: 'project rows added up per member' },
];

function resolveFile() {
  if (fileArg) {
    const direct = path.resolve(fileArg);
    if (fs.existsSync(direct)) return direct;
    console.error(`\n  Cannot find ${fileArg}\n`);
    process.exit(1);
  }
  // Nothing named — look for the workbook next to this script.
  const guess = ['HubStaffBudgetReport.xlsx', 'hubstaffbudgetreport.xlsx']
    .map((n) => path.join(__dirname, n))
    .find((p) => fs.existsSync(p));
  if (guess) return guess;
  console.error('\n  Usage: node import-history.js <file.xlsx|file.csv> [--overwrite]\n');
  process.exit(1);
}

async function main() {
  const file = resolveFile();
  console.log(`\n  Reading ${path.basename(file)}`);

  // Collect days from every sheet that has them; later sheets do not overwrite
  // earlier ones for the same date.
  const collected = new Map();
  const readNotes = [];

  const attempts = /\.(xlsx|xls)$/i.test(file)
    ? [...SHEETS, { sheet: undefined, onDuplicate: undefined, note: 'first matching sheet' }]
    : [{ sheet: undefined, onDuplicate: undefined, note: 'csv' }];

  for (const attempt of attempts) {
    // The catch-all pass is only needed when no named sheet produced anything.
    if (attempt.sheet === undefined && collected.size) break;
    let result;
    try {
      result = parseDays(file, {
        sheet: attempt.sheet,
        minMembersPerDay: MIN_MEMBERS,
        onDuplicate: attempt.onDuplicate,
      });
    } catch (err) {
      continue; // this sheet has no member/time table
    }
    if (!result.hasDateColumn) {
      readNotes.push(`  ${result.sheetName}: no date column, skipped — use the app to upload a single day`);
      continue;
    }
    let added = 0;
    for (const day of result.days) {
      if (collected.has(day.reportDate)) continue;
      collected.set(day.reportDate, { ...day, sourceSheet: result.sheetName });
      added++;
    }
    readNotes.push(
      `  ${result.sheetName}: ${result.days.length} days (${added} new) — ${attempt.note}` +
        (result.skipped.thinDays
          ? `; ignored ${result.skipped.thinDays} date(s) holding under ${MIN_MEMBERS} people`
          : '') +
        (result.skipped.duplicatesIgnored ? `; ignored ${result.skipped.duplicatesIgnored} repeated row(s)` : '')
    );
    if (attempt.sheet === undefined) break;
  }

  readNotes.forEach((n) => console.log(n));

  const days = [...collected.values()].sort((a, b) => a.reportDate.localeCompare(b.reportDate));
  if (!days.length) {
    console.error('\n  No dated days found in that file.\n');
    process.exit(1);
  }

  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('\n  MONGODB_URI is empty in the .env file. Add it and run this again.\n');
    process.exit(1);
  }
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000, dbName: process.env.MONGODB_DB || undefined });
  console.log('  Connected to MongoDB');

  // Every name that appears needs to be on the team list, or the history charts
  // have no one to attach the numbers to.
  const names = new Map();
  for (const day of days) for (const row of day.rows) names.set(row.name.trim().toLowerCase(), row.name);
  const existing = new Set((await Employee.find().select('lookupName').lean()).map((e) => e.lookupName));
  const missing = [...names.entries()].filter(([key]) => !existing.has(key));
  if (missing.length) {
    await Employee.insertMany(
      missing.map(([key, name]) => ({
        name,
        lookupName: key,
        email: '',
        exclude: /^hr$/i.test(name.trim()),
        excludeActivity: false,
        excludeHours: false,
      })),
      { ordered: false }
    ).catch(() => {});
    console.log(`  Added ${missing.length} name(s) to the team list with a blank email`);
  }

  let saved = 0;
  let replaced = 0;
  let untouched = 0;
  let records = 0;

  for (const day of days) {
    const already = await Report.findOne({ reportDate: day.reportDate }).select('_id').lean();
    if (already && !overwrite) {
      untouched++;
      continue;
    }
    await saveReport(day.reportDate, `${path.basename(file)} (${day.sourceSheet})`, day.rows);
    records += day.rows.length;
    if (already) replaced++;
    else saved++;
  }

  const total = await Report.countDocuments();
  const all = await Report.find().select('reportDate').sort({ reportDate: 1 }).lean();

  console.log('');
  console.log(`  added ${saved} day(s) · replaced ${replaced} · left alone ${untouched}`);
  console.log(`  ${records} member-day records written`);
  console.log(`  database now holds ${total} day(s): ${all[0]?.reportDate} to ${all[all.length - 1]?.reportDate}`);
  if (untouched && !overwrite) {
    console.log('  (run again with --overwrite to replace the days that were left alone)');
  }
  console.log('');

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error('\n  Failed:', err.message, '\n');
  process.exit(1);
});
