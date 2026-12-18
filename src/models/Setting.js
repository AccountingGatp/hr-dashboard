const mongoose = require('mongoose');

/**
 * Placeholders HR can use inside a subject or body. Anything in this list is
 * swapped for the person's real values when the email is built.
 */
const PLACEHOLDERS = [
  { token: '{name}', label: 'Full name', example: 'Example Person' },
  { token: '{firstName}', label: 'First name only', example: 'Example' },
  { token: '{activity}', label: 'Their activity', example: '34' },
  { token: '{time}', label: 'Their hours worked', example: '8:11:22' },
  { token: '{hours}', label: 'Their hours as a number', example: '8.19' },
  { token: '{activityStandard}', label: 'The activity rule', example: '40' },
  { token: '{hoursStandard}', label: 'The hours rule', example: '8.5' },
  { token: '{date}', label: 'The work day', example: '11 Aug 2026' },
];

/**
 * The two mails that exist. There is no combined mail: someone below standard
 * on both counts receives one of each, so every mail talks about exactly one
 * thing and can be sent, tracked and switched off on its own.
 */
const KINDS = ['activity', 'hours'];

const DEFAULT_CLOSING =
  'Kindly note that if the explanation provided is not appropriate or is not received within 24 hours, half-day salary may be deducted accordingly.';

const DEFAULTS = {
  activity: {
    subject: 'Low Efficiency – {date}',
    body: [
      'Dear {name}',
      '',
      'It has been recorded that your current efficiency level is {activity}% which is below the minimum expected standard of {activityStandard}%.',
      '',
      'Please share a reason for this low efficiency within 24 hours of receiving this email.',
      '',
      DEFAULT_CLOSING,
      '',
      'Regards,',
      'HR Team',
    ].join('\n'),
  },
  hours: {
    subject: 'Working Hours Below Standard – {date}',
    body: [
      'Dear {name}',
      '',
      'It has been recorded that your daily working hours are {time} hrs, which is below the required minimum standard of {hoursStandard} hours set by the company.',
      '',
      'Please share a reason for not completing the required working hours within 24 hours of receiving this email.',
      '',
      DEFAULT_CLOSING,
      '',
      'Regards,',
      'HR Team',
    ].join('\n'),
  },
};

const TemplateSchema = new mongoose.Schema(
  { subject: { type: String, default: '' }, body: { type: String, default: '' } },
  { _id: false }
);

const SettingSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'global', unique: true },
    activityThreshold: { type: Number, default: 40 }, // percent
    hoursThreshold: { type: Number, default: 8.5 }, // hours
    emailsEnabled: { type: Boolean, default: true },
    activityEmailsEnabled: { type: Boolean, default: true },
    hoursEmailsEnabled: { type: Boolean, default: true },
    workdays: { type: [Number], default: [0,1,2,3,4,5,6] },
    holidays: { type: [{ _id: false, date: String, note: String }], default: [] },
    ccEmails: { type: String, default: '' }, // comma separated, optional
    templates: {
      activity: { type: TemplateSchema, default: () => DEFAULTS.activity },
      hours: { type: TemplateSchema, default: () => DEFAULTS.hours },
    },
  },
  { timestamps: true }
);

SettingSchema.statics.load = async function () {
  let doc = await this.findOne({ key: 'global' });
  if (!doc) {
    const values = {
      key: 'global',
      activityThreshold: Number(process.env.ACTIVITY_THRESHOLD || 40),
      hoursThreshold: Number(process.env.HOURS_THRESHOLD || 8.5),
      ccEmails: process.env.MAIL_CC || '',
      templates: DEFAULTS,
    };
    try {
      return await this.findOneAndUpdate({ key: 'global' }, { $setOnInsert: values }, { upsert: true, new: true, setDefaultsOnInsert: false });
    } catch (err) {
      if (err.code !== 11000) throw err;
      return this.findOne({ key: 'global' });
    }
  }
  // Older records were saved before templates existed — fill in the gaps so the
  // app never tries to send an email with an empty body.
  let changed = false;
  for (const kind of KINDS) {
    if (!doc.templates || !doc.templates[kind] || !doc.templates[kind].body) {
      doc.templates = { ...(doc.templates || {}), [kind]: DEFAULTS[kind] };
      changed = true;
    }
  }
  if (changed) await doc.save();
  return doc;
};

SettingSchema.statics.DEFAULT_TEMPLATES = DEFAULTS;
SettingSchema.statics.KINDS = KINDS;
SettingSchema.statics.PLACEHOLDERS = PLACEHOLDERS;

module.exports = mongoose.model('Setting', SettingSchema);
