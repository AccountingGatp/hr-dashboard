const mongoose = require('mongoose');

/**
 * One document per team member. This is the only permanent record.
 *
 * There are three separate switches, so HR can silence one kind of email
 * without silencing the other:
 *
 *   exclude          never email this person at all (both kinds)
 *   excludeActivity  never send the LOW EFFICIENCY email
 *   excludeHours     never send the SHORT HOURS email
 *
 * Someone who is below standard on both, but is only excluded from one, still
 * gets the other email. Every switch is editable from the Team list tab.
 */
const EmployeeSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    // lookupName is the lowercased name used to match rows coming from Hubstaff
    lookupName: { type: String, required: true, unique: true, index: true },
    email: { type: String, default: '', trim: true, lowercase: true },
    exclude: { type: Boolean, default: false },
    excludeActivity: { type: Boolean, default: false },
    excludeHours: { type: Boolean, default: false },
    note: { type: String, default: '' },
    status: { type: String, enum: ['active','inactive','pending'], default: 'active' },
    department: { type: String, default: '' },
    manager: { type: String, default: '' },
    teamLead: { type: String, default: '' },
    joiningDate: { type: String, default: '' },
    leavingDate: { type: String, default: '' },
    activityThreshold: { type: Number, default: null, min: 0, max: 100 },
    hoursThreshold: { type: Number, default: null, min: 0, max: 24 },
    pauseUntil: { type: String, default: '' },
    externalId: { type: String, default: '' },
    aliases: { type: [String], default: [] },
    leaves: { type: [{ _id: false, date: String, fraction: Number, note: String }], default: [] },
  },
  { timestamps: true }
);

EmployeeSchema.pre('validate', function () {
  if (this.name) this.lookupName = this.name.trim().replace(/\s+/g,' ').toLowerCase();
});

module.exports = mongoose.model('Employee', EmployeeSchema);
