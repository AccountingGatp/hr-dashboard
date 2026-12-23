const express = require('express');
const multer = require('multer');

const Employee = require('../models/Employee');
const Report = require('../models/Report');
const Setting = require('../models/Setting');
const {preview,commit}=require('../lib/ingest');
const trackerImport=require('../lib/trackerImport');
const {validDate,isEmail,validMeasure}=require('../lib/policy');
const {audit}=require('../lib/audit');
const { saveReport, noClaims } = require('../lib/saveReport');
const { buildDashboard, buildHistory, buildMemberHistory } = require('../lib/evaluate');

const router = express.Router();

// Vercel's filesystem is read-only. Parse the temporary in-memory upload.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024, files: 1, fields: 8 },
  fileFilter: (req, file, cb) => {
    if (/\.(csv|xlsx|xls)$/i.test(file.originalname)) return cb(null, true);
    cb(Object.assign(new Error('Upload the Hubstaff report as .csv, .xlsx or .xls.'), { status: 400 }));
  },
});

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** One day: rows, thresholds, who is flagged. ?date=YYYY-MM-DD for an older day. */
router.get('/dashboard', async (req, res, next) => {
  try {
    if(req.query.date!==undefined&&!validDate(req.query.date))return res.status(400).json({error:'Invalid report date.'});
    const date=req.query.date||undefined;
    res.json(await buildDashboard(date));
  } catch (err) {
    next(err);
  }
});

/** Every stored day, newest first. */
router.get('/history', async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 90, 1), 400);
    res.json(await buildHistory({ limit }));
  } catch (err) {
    next(err);
  }
});

/** One person across every stored day. */
router.get('/member/:name/history', async (req, res, next) => {
  try {
    res.json(await buildMemberHistory(req.params.name));
  } catch (err) {
    next(err);
  }
});

/**
 * Upload a Hubstaff report. Saved under its own date, so history builds up.
 * Uploading the same date again replaces just that day.
 */
// Both routes are behind the existing HR authentication middleware.
router.post('/tracker/preview',async(req,res)=>res.json(await trackerImport.preview(req.body.date,req.user)));
router.post('/tracker/employee/add',async(req,res)=>res.status(201).json(await trackerImport.addEmployee(req.body.token,req.body.trackerId,req.user)));
router.post('/tracker/commit',async(req,res)=>res.json(await trackerImport.commit(req.body.token,req.user)));
router.post('/upload/preview',upload.single('file'),async(req,res)=>{
  if(!req.file)return res.status(400).json({error:'Choose a file first.'});
  res.json(await preview(req.file,req.body,req.user));
});
router.post('/upload',upload.single('file'),async(req,res)=>{
  if(!req.file)return res.status(400).json({error:'Choose a file first.'});
  res.json(await commit(req.file,req.body,req.user));
});
router.delete('/report/:date',async(req,res)=>{
  if(!validDate(req.params.date))return res.status(400).json({error:'Invalid date.'});
  const expected=req.body?.expectedUpdatedAt;
  if(expected!==undefined&&(typeof expected!=='string'||!Number.isFinite(Date.parse(expected))))return res.status(400).json({error:'Invalid report version. Refresh and try again.'});
  const result=await Report.updateOne({reportDate:req.params.date,rows:noClaims,archivedAt:null,...(expected?{updatedAt:new Date(expected)}:{})},{$set:{archivedAt:new Date()}});
  if(!result.matchedCount)return res.status(409).json({error:'Report was changed, is already in Trash, is missing, or has an unresolved email. Refresh and try again.'});
  await audit(req.user,'report.archive',req.params.date);
  res.json({ok:true,trashed:true});
});
router.post('/report/:date/restore',async(req,res)=>{
  if(!validDate(req.params.date))return res.status(400).json({error:'Invalid date.'});
  const result=await Report.updateOne({reportDate:req.params.date,archivedAt:{$ne:null}},{$set:{archivedAt:null}});
  if(!result.matchedCount)return res.status(404).json({error:'Archived report not found.'});
  await audit(req.user,'report.restore',req.params.date);res.json({ok:true});
});
router.patch('/report/:date/finalize',async(req,res)=>{
  if(!validDate(req.params.date)||typeof req.body.finalized!=='boolean')return res.status(400).json({error:'Invalid report status.'});
  const result=await Report.updateOne({reportDate:req.params.date,rows:noClaims,archivedAt:null,...(req.body.finalized?{source:{$ne:'hubstaff_daily'}}:{})},{$set:{finalized:req.body.finalized}});
  if(!result.matchedCount)return res.status(409).json({error:'Report is unavailable, requires delivery verification, or needs a completed Daily Report re-upload.'});
  await audit(req.user,'report.finalize',req.params.date,{finalized:req.body.finalized});res.json({ok:true});
});
function settingsView(s) {
  return {activityThreshold:s.activityThreshold,hoursThreshold:s.hoursThreshold,ccEmails:s.ccEmails||'',
    emailsEnabled:s.emailsEnabled!==false,activityEmailsEnabled:s.activityEmailsEnabled!==false,hoursEmailsEnabled:s.hoursEmailsEnabled!==false,
    workdays:s.workdays||[0,1,2,3,4,5,6],holidays:s.holidays||[],timezone:process.env.REPORT_TIMEZONE||'Asia/Kolkata'};
}
router.get('/settings',async(req,res)=>res.json(settingsView(await Setting.load())));
router.patch('/settings',async(req,res)=>{
  const s=await Setting.load(),patch={};
  for(const [k,max] of [['activityThreshold',100],['hoursThreshold',24]])if(req.body[k]!==undefined){
    if(!validMeasure(req.body[k],max))return res.status(400).json({error:'Invalid '+k});
    patch[k]=req.body[k];
  }
  for(const k of ['emailsEnabled','activityEmailsEnabled','hoursEmailsEnabled'])if(req.body[k]!==undefined){
    if(typeof req.body[k]!=='boolean')return res.status(400).json({error:'Invalid '+k});
    patch[k]=req.body[k];
  }
  if(req.body.ccEmails!==undefined){
    const cc=String(req.body.ccEmails).trim();
    if(cc&&(!cc.split(',').every(e=>isEmail(e))||cc.length>1000))return res.status(400).json({error:'Enter valid comma-separated CC addresses.'});
    patch.ccEmails=cc;
  }
  if(req.body.workdays!==undefined){
    if(!Array.isArray(req.body.workdays)||!req.body.workdays.every(d=>Number.isInteger(d)&&d>=0&&d<=6))return res.status(400).json({error:'Invalid working days.'});
    patch.workdays=[...new Set(req.body.workdays)];
  }
  const before=settingsView(s);
  Object.assign(s,patch);await s.save();
  await audit(req.user,'settings.update','global',{before,patch});
  res.json(settingsView(s));
});
router.put('/holidays',async(req,res)=>{
  const {date,note=''}=req.body||{};
  if(!validDate(date)||typeof note!=='string'||note.length>1000)return res.status(400).json({error:'Enter a valid holiday date.'});
  const s=await Setting.load();
  s.holidays=[...(s.holidays||[]).filter(h=>h.date!==date),{date,note}];await s.save();
  await audit(req.user,'holiday.save',date,{note});res.json(settingsView(s));
});
router.delete('/holidays/:date',async(req,res)=>{
  if(!validDate(req.params.date))return res.status(400).json({error:'Invalid holiday date.'});
  const s=await Setting.load();s.holidays=(s.holidays||[]).filter(h=>h.date!==req.params.date);await s.save();
  await audit(req.user,'holiday.remove',req.params.date);res.json(settingsView(s));
});

/** The placeholder list, shown as clickable chips in the editor. */
router.get('/templates', async (req, res, next) => {
  try {
    const settings = await Setting.load();
    res.json({
      templates: settings.templates,
      placeholders: Setting.PLACEHOLDERS,
      defaults: Setting.DEFAULT_TEMPLATES,
    });
  } catch (err) {
    next(err);
  }
});

/** Save an edited template. Body: { kind: 'activity'|'hours', subject, body } */
router.patch('/templates', async (req, res, next) => {
  try {
    const kind = String(req.body.kind || '');
    if (!Setting.KINDS.includes(kind)) {
      return res.status(400).json({ error: 'Unknown template.' });
    }
    const subject = String(req.body.subject || '').trim();
    const body = String(req.body.body || '').replace(/\r\n/g, '\n').trim();
    if (!subject) return res.status(400).json({ error: 'The subject cannot be empty.' });
    if (!body) return res.status(400).json({ error: 'The message cannot be empty.' });

    // Catch a mistyped placeholder before it goes out in a real email.
    const known = new Set(Setting.PLACEHOLDERS.map((p) => p.token.slice(1, -1)));
    const unknown = [...`${subject}\n${body}`.matchAll(/\{(\w+)\}/g)]
      .map((m) => m[1])
      .filter((k) => !known.has(k));
    if (unknown.length) {
      return res.status(400).json({
        error: `Not a real placeholder: {${[...new Set(unknown)].join('}, {')}}. Use the buttons above the box.`,
      });
    }

    const settings = await Setting.load();
    settings.templates[kind] = { subject, body };
    settings.markModified('templates');
    await settings.save();
    await audit(req.user,'template.update',kind);
    res.json({ templates: settings.templates });
  } catch (err) {
    next(err);
  }
});

/** Put one template back to the original wording. */
router.post('/templates/reset', async (req, res, next) => {
  try {
    const kind = String(req.body.kind || '');
    if (!Setting.KINDS.includes(kind)) {
      return res.status(400).json({ error: 'Unknown template.' });
    }
    const settings = await Setting.load();
    settings.templates[kind] = Setting.DEFAULT_TEMPLATES[kind];
    settings.markModified('templates');
    await settings.save();
    await audit(req.user,'template.update',kind);
    res.json({ templates: settings.templates });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
