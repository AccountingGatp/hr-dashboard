/**
 * Force-loads seed/initial-members.csv into MongoDB, right now.
 *
 * Unlike the automatic seed at startup, this does NOT skip when the collection
 * already has rows. Run it any time:
 *
 *   node seed-now.js              add missing people, fill in blank emails only
 *   node seed-now.js --overwrite  also replace emails that are already set
 *   node seed-now.js --flags      also push the three exclude columns from the
 *                                 CSV onto people who already exist
 *
 * Nothing is deleted, and an email HR typed in the app is never overwritten
 * unless you pass --overwrite.
 *
 * Note on --flags: without it, the exclude columns only apply to people being
 * added for the first time, so switches HR has flipped inside the app are left
 * alone. Use --flags when you have edited the CSV and want that to win.
 */
require('dotenv').config();

const mongoose = require('mongoose');
const Employee = require('./src/models/Employee');
const { readSeedMembers } = require('./src/lib/parse');

const overwrite = process.argv.includes('--overwrite');
const syncFlags = process.argv.includes('--flags');

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('\n  MONGODB_URI is empty in the .env file. Add it and run this again.\n');
    process.exit(1);
  }

  const members = readSeedMembers();
  if (!members.length) {
    console.error('\n  seed/initial-members.csv is missing or empty.\n');
    process.exit(1);
  }
  console.log(`\n  Read ${members.length} rows from seed/initial-members.csv`);

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000, dbName: process.env.MONGODB_DB || undefined });
  console.log('  Connected to MongoDB');

  let added = 0;
  let filled = 0;
  let replaced = 0;
  let flagged = 0;
  let untouched = 0;

  for (const m of members) {
    const lookupName = m.name.trim().toLowerCase();
    const existing = await Employee.findOne({ lookupName });

    if (!existing) {
      await Employee.create({
        name: m.name,
        lookupName,
        email: m.email || '',
        exclude: m.exclude,
        excludeActivity: m.excludeActivity,
        excludeHours: m.excludeHours,
      });
      added++;
      continue;
    }

    let touched = false;

    if (m.email && !existing.email) {
      existing.email = m.email;
      filled++;
      touched = true;
    } else if (m.email && overwrite && existing.email !== m.email) {
      existing.email = m.email;
      replaced++;
      touched = true;
    }

    if (syncFlags) {
      const changed =
        existing.exclude !== m.exclude ||
        Boolean(existing.excludeActivity) !== m.excludeActivity ||
        Boolean(existing.excludeHours) !== m.excludeHours;
      if (changed) {
        existing.exclude = m.exclude;
        existing.excludeActivity = m.excludeActivity;
        existing.excludeHours = m.excludeHours;
        flagged++;
        touched = true;
      }
    }

    if (touched) await existing.save();
    else untouched++;
  }

  const total = await Employee.countDocuments();
  const missing = await Employee.find({ email: '', exclude: false }).select('name').lean();

  console.log(
    `\n  added ${added} · filled ${filled} blank email(s) · replaced ${replaced}` +
      `${syncFlags ? ` · exclude switches updated on ${flagged}` : ''} · left alone ${untouched}`
  );
  console.log(`  team list now holds ${total} members`);
  if (!syncFlags) {
    console.log('  exclude switches left as they are — re-run with --flags to push them from the CSV');
  }

  const noEff = await Employee.find({ excludeActivity: true }).select('name').sort({ name: 1 }).lean();
  const noHrs = await Employee.find({ excludeHours: true }).select('name').sort({ name: 1 }).lean();
  console.log(`  no low-efficiency email (${noEff.length}): ${noEff.map((m) => m.name).join(', ') || 'nobody'}`);
  console.log(`  no short-hours email (${noHrs.length}): ${noHrs.map((m) => m.name).join(', ') || 'nobody'}`);

  if (missing.length) {
    console.log(`  still no email: ${missing.map((m) => m.name).join(', ')}`);
  } else {
    console.log('  every member has an email address');
  }
  console.log('');

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error('\n  Failed:', err.message, '\n');
  process.exit(1);
});
