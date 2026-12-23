const mongoose = require('mongoose');

/**
 * One document per work day. Uploading the same date again replaces that day's
 * rows but leaves every other day untouched, so history builds up date-wise.
 */
/**
 * One stored row = one person on one day.
 *
 * The two mails are tracked separately, so sending the efficiency batch does
 * not mark the hours mail as done. `mailSent` is kept as "at least one mail
 * went out" for the history screen and for older reports saved before the
 * split.
 */
const RowSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    sourceName: { type: String, default: '' },
    employeeId: { type: String, default: '' },
    policy: { type: mongoose.Schema.Types.Mixed, default: undefined },
    activityUnavailable: { type: Boolean, default: false }, // hours-only daily export; no per-day activity
    absent: { type: Boolean, default: false }, // no tracked time at successful fetch
    dataIssues: { type: [String], default: [] },
    mailEvents: { type: [mongoose.Schema.Types.Mixed], default: [] },
    followups: { type: mongoose.Schema.Types.Mixed, default: undefined },
    skips: { type: mongoose.Schema.Types.Mixed, default: undefined },
    timeText: { type: String, default: '' }, // e.g. "8:11:22"
    hours: { type: Number, default: 0 }, // e.g. 8.19
    activity: { type: Number, default: 0 }, // percent, e.g. 34
    mailSent: { type: Boolean, default: false },
    mailSentAt: { type: Date, default: null },
    mailError: { type: String, default: '' },
    // low-efficiency mail
    activityMailClaim: { type: String, default: '' },
    activityMailSent: { type: Boolean, default: false },
    activityMailSentAt: { type: Date, default: null },
    activityMailError: { type: String, default: '' },
    // short-hours mail
    hoursMailClaim: { type: String, default: '' },
    hoursMailSent: { type: Boolean, default: false },
    hoursMailSentAt: { type: Date, default: null },
    hoursMailError: { type: String, default: '' },
  },
  { _id: false }
);

const ReportSchema = new mongoose.Schema(
  {
    reportDate: { type: String, required: true, unique: true, index: true }, // YYYY-MM-DD
    sourceFile: { type: String, default: '' },
    rows: { type: [RowSchema], default: [] },
    uploadedAt: { type: Date, default: Date.now },
    source: { type: String, default: 'file' },
    trackerFetchedAt: { type: Date, default: null },
    archivedAt: { type: Date, default: null },
    finalized: { type: Boolean, default: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Report', ReportSchema);
