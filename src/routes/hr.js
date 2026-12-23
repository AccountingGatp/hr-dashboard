const express=require('express');
const XLSX=require('xlsx');
const Report=require('../models/Report');
const Employee=require('../models/Employee');
const AuditEvent=require('../models/AuditEvent');
const ReportRevision=require('../models/ReportRevision');
const {rangeData,buildDashboard}=require('../lib/evaluate');
const {validDate,dateKey}=require('../lib/policy');
const {audit}=require('../lib/audit');
const {noClaims}=require('../lib/saveReport');
const router=express.Router();
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const kinds=['activity','hours'];
function range(q) {
  const to=q.to||dateKey(),from=q.from||(()=>{const d=new Date(to+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-30);return Number.isNaN(+d)?'':d.toISOString().slice(0,10);})();
  if(!validDate(from)||!validDate(to)||from>to||(Date.parse(to)-Date.parse(from))/86400000>366)throw fail('Choose a valid range of at most 366 days.');
  return {from,to,includeArchived:q.archived==='1',onlyArchived:q.archived==='only',limit:367};
}
function filterRows(rows,q) {
  const search=String(q.search||'').trim().toLowerCase();
  return rows.filter(r=>(!q.department||r.department===q.department)&&(!q.manager||r.manager===q.manager)&&(!q.teamLead||r.teamLead===q.teamLead)&&(!q.employeeId||r.employeeId===q.employeeId)
    &&(!search||[r.displayName,r.email,r.department,r.manager,r.teamLead].some(v=>String(v||'').toLowerCase().includes(search)))
    &&(!q.status||q.status==='all'||(q.status==='flagged'&&r.flagged)||(q.status==='absent'&&r.absent)||(q.status==='missing'&&(r.missing||r.refreshRequired||r.dataIssues?.length))||(q.status==='exception'&&r.exception)||(q.status==='sent'&&r.mailSent)||(q.status==='pending'&&r.sendable)));
}
function compactRow(r) {
  const {name,displayName,employeeId,department,manager,teamLead,email,hours,activity,activityUnavailable,activityThreshold,hoursThreshold,legacyPolicy,exception,missing,absent,flagged,lowHours,lowActivity,refreshRequired,dataIssues,activityState,hoursState,mailSent,hold}=r;
  return {name,displayName,employeeId,department,manager,teamLead,email,hours,activity,activityUnavailable,activityThreshold,hoursThreshold,legacyPolicy,exception,missing,absent,flagged,lowHours,lowActivity,refreshRequired,dataIssues,activityState,hoursState,mailSent,hold};
}
router.get('/range',async(req,res)=>{
  const data=await rangeData(range(req.query));
  const {summarize}=require('../lib/evaluate');
  const days=data.days.map(({rows:raw,...d})=>{const rows=filterRows(raw,req.query);return {...d,rows:req.query.detailDate===d.reportDate?rows.map(compactRow):[],summary:summarize(rows)};});
  res.json({days});
});
router.get('/followups',async(req,res)=>{
  const data=await rangeData({...range(req.query),includeArchived:true});
  const all=data.days.flatMap(d=>d.rows.flatMap(r=>kinds.filter(k=>r[k+'MailSent']).map(kind=>{
    const f=r.followups?.[kind]||{};
    const sentAt=r[kind+'MailSentAt']||r.mailSentAt||null;
    return {name:r.name,displayName:r.displayName,kind,date:d.reportDate,status:f.status||'awaiting',note:f.note||'',sentAt,
      overdue:(f.status||'awaiting')==='awaiting'&&!!sentAt&&Date.now()-new Date(sentAt).getTime()>24*3600000};
  })));
  const status=req.query.status||'all',search=String(req.query.search||'').toLowerCase();
  const matched=all.filter(r=>(status==='all'||r.status===status||(status==='overdue'&&r.overdue))&&(!search||r.displayName.toLowerCase().includes(search)));
  const page=Math.min(10000,Math.max(1,Math.floor(Number(req.query.page)||1))),size=100;
  const summary={awaiting:all.filter(r=>r.status==='awaiting').length,overdue:all.filter(r=>r.overdue).length,responded:all.filter(r=>r.status==='responded').length,resolved:all.filter(r=>r.status==='resolved').length};
  res.json({rows:matched.slice((page-1)*size,page*size),total:matched.length,page,size,summary});
});
router.get('/export',async(req,res)=>{
  const data=await rangeData(range(req.query));
  const rows=data.days.flatMap(d=>filterRows(d.rows,req.query).map(r=>({
    Date:d.reportDate,Employee:r.displayName,Department:r.department,Manager:r.manager,'Team lead':r.teamLead,
    'Worked hours':r.hours??'',Activity:r.activityUnavailable?'Not available':r.activity??'','Expected hours':r.hoursThreshold,'Expected activity':r.activityThreshold,
    Status:r.exception||(r.absent?'Absent':r.missing?'Missing data':r.refreshRequired?'Refresh required':(r.dataIssues||[]).length?'Review data':r.flagged?'Below standard':r.activityUnavailable?'Hours meet standard':'Meets standard'),
    'Activity email':r.activityState,'Hours email':r.hoursState,'Report archived':d.archivedAt?'Yes':'No','Policy basis':r.legacyPolicy?'Current (legacy)':'Saved report',
  })));
  const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.json_to_sheet(rows),'Employee review');
  const buffer=XLSX.write(wb,{bookType:'xlsx',type:'buffer',compression:true});
  if(buffer.length>4*1024*1024)throw fail('Export is too large. Choose a smaller date range.');
  res.set('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.set('Content-Disposition','attachment; filename="hr-review.xlsx"');res.send(buffer);
});
router.get('/audit',async(req,res)=>{
  const events=await AuditEvent.find().sort({at:-1}).limit(200).lean();
  res.json({events});
});
router.get('/revisions/:date',async(req,res)=>{
  if(!validDate(req.params.date))throw fail('Invalid date.');
  const revisions=await ReportRevision.find({reportDate:req.params.date}).sort({at:-1}).select('version actor at report.sourceFile report.uploadedAt').limit(100).lean();
  res.json({revisions});
});
router.get('/revisions/:date/:id/export',async(req,res)=>{
  if(!validDate(req.params.date))throw fail('Invalid date.');
  const rev=await ReportRevision.findOne({_id:req.params.id,reportDate:req.params.date}).lean();if(!rev)throw fail('Revision not found.',404);
  const rows=(rev.report.rows||[]).map(r=>({Name:r.name,Hours:r.hours,Activity:r.activity,'Activity sent':!!r.activityMailSent,'Hours sent':!!r.hoursMailSent}));
  const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.json_to_sheet(rows),'Previous version');
  res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').attachment('hr-previous-version.xlsx').send(XLSX.write(wb,{bookType:'xlsx',type:'buffer'}));
});
router.patch('/reminder',async(req,res)=>{
  const {date,name,kind,action,note='',status}=req.body||{};
  if(!validDate(date)||typeof name!=='string'||!name||!kinds.includes(kind)||typeof note!=='string'||note.length>5000)throw fail('Invalid reminder action.');
  const report=await Report.findOne({reportDate:date}).lean();
  const row=report?.rows.find(r=>r.name===name);
  if(!row)throw fail('Reminder record not found.',404);
  const field=kind+'Mail',sent=!!(row[field+'Sent']||(row.mailSent&&row[field+'Sent']===undefined));
  const match={name,[field+'Claim']:{$in:[null,'']}};
  const filter={_id:report._id,updatedAt:report.updatedAt,rows:{$elemMatch:match}};
  const prefix='rows.$.',at=new Date(),actor=req.user;let update;
  if(action==='skip'||action==='unskip'){
    if(sent||report.archivedAt)throw fail('Sent or archived reminders cannot be skipped.',409);
    if(!note.trim())throw fail('Enter a reason.');
    update=action==='skip'?{$set:{[prefix+'skips.'+kind]:{note,actor,at}}}:{$unset:{[prefix+'skips.'+kind]:1}};
  }else if(action==='followup'){
    if(!sent)throw fail('Record follow-ups only after a reminder has been sent.',409);
    if(!['awaiting','responded','resolved'].includes(status))throw fail('Invalid follow-up status.');
    if(status!=='awaiting'&&!note.trim())throw fail('Enter the response or resolution note.');
    update={$set:{[prefix+'followups.'+kind]:{status,note,actor,at}}};
  }else if(action==='verify'){
    if(!row[field+'Claim'])throw fail('No delivery is awaiting verification.',409);
    if(!['delivered','not delivered'].includes(status)||!note.trim())throw fail('Select the verified outcome and enter evidence or a reason.');
    // Never clear a claim immediately after the SMTP attempt, even if a UI is stale.
    if(!report.updatedAt||Date.now()-new Date(report.updatedAt).getTime()<10*60*1000)throw fail('Wait at least ten minutes and verify SMTP delivery before clearing a claim.',409);
    match[field+'Claim']=row[field+'Claim'];
    const set={[prefix+field+'Claim']:'',[prefix+field+'Error']:''};
    if(status==='delivered'){set[prefix+field+'Sent']=true;set[prefix+field+'SentAt']=at;set[prefix+'mailSent']=true;set[prefix+'mailSentAt']=at;}
    update={$set:set,$push:{[prefix+'mailEvents']:{kind,status:'verified '+status,note,actor,at}}};
  }else throw fail('Unknown reminder action.');
  const result=await Report.updateOne(filter,update);
  if(!result.matchedCount)throw fail('Reminder changed. Refresh and review again.',409);
  await audit(actor,'reminder.'+action,date+' / '+name+' / '+kind,{status,note});
  res.json({ok:true});
});
module.exports=router;
