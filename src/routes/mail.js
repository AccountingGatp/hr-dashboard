const express = require('express');
const { deliverOne } = require('../lib/mailDelivery');
const { buildDashboard } = require('../lib/evaluate');
const { buildEmail, sendEmail, verifySmtp, smtpConfigured } = require('../lib/mailer');
const {validDate}=require('../lib/policy');
const {issue,read,digest}=require('../lib/approval');

const router = express.Router();

const KINDS = ['activity', 'hours'];

/**
 * The two mails are two separate queues.
 *
 *   kind=activity   the Low Efficiency mail
 *   kind=hours      the Working Hours Below Standard mail
 *
 * There is no combined mail. Someone below standard on both counts gets one of
 * each — two separate emails, each talking only about its own subject — and
 * each is tracked on its own, so sending the efficiency batch never marks the
 * hours mail as done.
 */

/** Build the list of (person, kind) mails that are outstanding. */
function collect({ rows, thresholds, templates, report }, { kind, names, resend }) {
  const wanted = KINDS.includes(kind) ? [kind] : KINDS;
  const only = Array.isArray(names) ? new Set(names.map((n) => String(n).toLowerCase())) : null;

  const out = [];
  for (const r of rows) {
    if (r.absent) continue; // absence is never a reminder recipient
    if (only && !only.has(r.name.toLowerCase())) continue;
    for (const k of wanted) {
      const sendable = k === 'activity' ? r.sendableActivity : r.sendableHours;
      const sent = k === 'activity' ? r.activityMailSent : r.hoursMailSent;
      if (!sendable) continue;
      if (sent) continue;
      out.push({
        name: r.name,
        displayName: r.displayName || r.name,
        email: r.email,
        kind: k,
        sent,
        sentAt: k === 'activity' ? r.activityMailSentAt : r.hoursMailSentAt,
        ...buildEmail({
          name: r.displayName || r.name,
          activity: r.activity,
          hours: r.hours,
          timeText: r.timeText,
          // Template chosen by kind. Never "both".
          reason: k,
          activityThreshold: r.activityThreshold ?? thresholds.activityThreshold,
          hoursThreshold: r.hoursThreshold ?? thresholds.hoursThreshold,
          reportDate: report && report.reportDate,
          templates,
        }),
      });
    }
  }
  return out;
}

/** Exact text of every email that would go out, without sending anything. */
function approvalFingerprint(dash,target){
  return digest({report:dash.report?.id,uploadedAt:dash.report?.uploadedAt,date:dash.report?.reportDate,
    name:target.name,kind:target.kind,email:target.email,subject:target.subject,text:target.text,cc:dash.thresholds.ccEmails||''});
}
router.post('/preview',async(req,res)=>{
  const {date,kind,names}=req.body||{};
  if(!validDate(date)||!KINDS.includes(kind)||!Array.isArray(names)||!names.length||names.length>1000)return res.status(400).json({error:'Select a report date, email type and recipients.'});
  const dash=await buildDashboard(date);
  const previews=collect(dash,{kind,names,resend:false}).map(p=>({...p,approval:issue('mail',{actor:req.user,date,kind,name:p.name,fingerprint:approvalFingerprint(dash,p)})}));
  res.json({previews,cc:dash.thresholds.ccEmails,kind,date});
});

/** Check the Google app password / SMTP host actually work. */
router.get('/check', async (req, res) => {
  res.json(await verifySmtp());
});

/** Send one email to a chosen address so HR can see what it looks like. */
router.post('/test', async (req, res, next) => {
  try {
    const to = String(req.body.to || '').trim();
    if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(to)) return res.status(400).json({ error: 'Enter one valid email address to send the test to.' });
    const kind = KINDS.includes(req.body.kind) ? req.body.kind : 'activity';
    const { thresholds, templates, report } = await buildDashboard();
    const mail = buildEmail({
      name: 'Test User',
      activity: 34,
      hours: 8.19,
      timeText: '8:11:22',
      reason: kind,
      activityThreshold: thresholds.activityThreshold,
      hoursThreshold: thresholds.hoursThreshold,
      reportDate: (report && report.reportDate) || new Date().toISOString().slice(0, 10),
      templates,
    });
    await sendEmail({ to, subject: `[TEST] ${mail.subject}`, text: mail.text, html: mail.html });
    res.json({ ok: true, to, kind });
  } catch (err) {
    next(err);
  }
});

/**
 * Send one batch. Body:
 *   { kind: 'activity' | 'hours',   which mail to send (omit for both queues)
 *     names: ['Someone'],           optional — limit to these people
 *     resend: true,                 optional — send again even if already sent
 *     date: 'YYYY-MM-DD' }          optional — an older day
 */
router.post('/send',async(req,res)=>{
  const {date,kind,approvals}=req.body||{};
  if(!validDate(date)||!KINDS.includes(kind)||!Array.isArray(approvals)||!approvals.length||approvals.length>4)
    return res.status(400).json({error:'Approve 1–4 reviewed emails for an explicit work date.'});
  if(!smtpConfigured())return res.status(503).json({error:'Email is not configured. Ask IT to configure SMTP.'});
  const sent=[],failed=[],skipped=[];
  for(const token of approvals){
    const approved=read('mail',token);
    if(!approved||approved.actor!==req.user||approved.date!==date||approved.kind!==kind){
      skipped.push({error:'Email approval expired or invalid. Preview again.'});continue;
    }
    // Re-read live rules, recipient, template, report version and delivery state
    // for each individual reminder, not just once at the start of a long batch.
    const dash=await buildDashboard(date);
    const t=collect(dash,{kind,names:[approved.name]}).find(p=>p.name===approved.name);
    if(!t||approvalFingerprint(dash,t)!==approved.fingerprint){
      skipped.push({name:approved.name,error:'Email eligibility or content changed. Preview again.'});continue;
    }
    const result=await deliverOne(dash.report,t,dash.thresholds.ccEmails||undefined,false,null,req.user);
    const entry={name:t.name,email:t.email,kind};
    if(result.status==='sent')sent.push(entry);
    else if(result.status==='skipped')skipped.push({...entry,error:result.error});
    else failed.push({...entry,error:result.error});
  }
  res.json({sent,failed,skipped,kind,dashboard:await buildDashboard(date)});
});
module.exports = router;
