const Employee=require('../models/Employee');
const Report=require('../models/Report');
const Setting=require('../models/Setting');
const {employeeLookup,dayPolicy,evaluateRow,isEmail,dateKey,validDate,trackerRefreshRequired}=require('./policy');
const round=(n,d=2)=>Math.round(n*10**d)/10**d;
const avg=vals=>vals.length?round(vals.reduce((s,x)=>s+x,0)/vals.length):null;
function summarize(rows) {
  const count=fn=>rows.filter(fn).length;
  const valid=rows.filter(r=>!r.missing&&!r.absent&&!r.dataIssues.length&&!r.refreshRequired&&!r.exception);
  return {members:count(r=>!r.missing&&!r.absent),absent:count(r=>r.absent),active:count(r=>r.employeeStatus==='active'),
    expected:count(r=>!r.exception),flagged:count(r=>r.flagged),lowActivity:count(r=>r.lowActivity),lowHours:count(r=>r.lowHours),
    missingData:count(r=>!r.exception&&!r.absent&&(r.missing||r.refreshRequired||r.dataIssues.length>0)),leave:count(r=>r.policy?.leaveFraction>0),
    sendable:count(r=>r.sendable),excluded:count(r=>r.suppressed),partlyExcluded:count(r=>!r.suppressed&&(r.skippedActivity||r.skippedHours)),
    missingEmail:count(r=>r.missingEmail),alreadySent:count(r=>r.mailSent),
    activityDue:count(r=>r.pendingActivity),activityPending:count(r=>r.pendingActivity),activitySent:count(r=>r.activityMailSent),
    hoursDue:count(r=>r.pendingHours),hoursPending:count(r=>r.pendingHours),hoursSent:count(r=>r.hoursMailSent),
    verificationRequired:count(r=>r.activityState==='Verification required'||r.hoursState==='Verification required'),
    avgActivity:avg(valid.map(r=>r.activity).filter(Number.isFinite)),avgHours:avg(valid.map(r=>r.hours).filter(Number.isFinite)),totalHours:round(valid.reduce((sum,r)=>sum+r.hours,0))};
}
function reportRows(report,employees,settings,date,includeMissing=true) {
  const lookup=employeeLookup(employees);
  const seen=new Set();
  const rows=(report?.rows||[]).map(raw=>{
    const emp=lookup.find(raw);
    if(emp)seen.add(String(emp._id));
    return evaluateRow(raw,emp,settings,date,report);
  });
  if(includeMissing) for(const emp of employees) {
    if(seen.has(String(emp._id)))continue;
    const policy=dayPolicy(emp,settings,date);
    if(policy.exception&&policy.exception!=='Full-day leave'&&policy.exception!=='Holiday'&&policy.exception!=='Non-working day')continue;
    rows.push(evaluateRow({name:emp.name,employeeId:String(emp._id),missing:true,hours:null,activity:null,timeText:''},emp,settings,date,report));
  }
  return rows;
}
async function buildDashboard(date) {
  const [storedReport,employees,settings,dates]=await Promise.all([
    date?Report.findOne({reportDate:date}).lean():Report.findOne({archivedAt:null}).sort({reportDate:-1}).lean(),
    Employee.find().sort({name:1}).lean(),Setting.load(),Report.find({archivedAt:null}).select('reportDate').sort({reportDate:-1}).lean()
  ]);
  const report=storedReport?.archivedAt?null:storedReport;
  const trashed=storedReport?.archivedAt?{reportDate:storedReport.reportDate,source:storedReport.source||'file',sourceFile:storedReport.sourceFile,archivedAt:storedReport.archivedAt,updatedAt:storedReport.updatedAt,rows:storedReport.rows.length}:null;
  const selectedDate=report?.reportDate||date||dateKey();
  const rows=reportRows(report,employees,settings,selectedDate);
  const thresholds={activityThreshold:settings.activityThreshold,hoursThreshold:settings.hoursThreshold,ccEmails:settings.ccEmails||'',
    emailsEnabled:settings.emailsEnabled!==false,activityEmailsEnabled:settings.activityEmailsEnabled!==false,hoursEmailsEnabled:settings.hoursEmailsEnabled!==false};
  return {report:report?{reportDate:report.reportDate,sourceFile:report.sourceFile,source:report.source||'file',uploadedAt:report.uploadedAt,updatedAt:report.updatedAt,trackerFetchedAt:report.trackerFetchedAt||null,
      trackerRefreshRequired:trackerRefreshRequired(report,selectedDate),id:String(report._id),archivedAt:report.archivedAt||null,finalized:report.finalized!==false}:null,
    trashed,selectedDate,availableDates:dates.map(d=>d.reportDate),thresholds,templates:settings.templates?.toObject?settings.templates.toObject():settings.templates,
    rows,summary:summarize(rows),roster:{active:employees.filter(e=>(e.status||'active')==='active').length,inactive:employees.filter(e=>e.status==='inactive').length,pending:employees.filter(e=>e.status==='pending').length}};
}
async function rangeData({from,to,includeArchived=false,onlyArchived=false,limit=366}={}) {
  const filter=onlyArchived?{archivedAt:{$ne:null}}:includeArchived?{}:{archivedAt:null};
  if(from||to)filter.reportDate={...(from?{$gte:from}:{}),...(to?{$lte:to}:{})};
  const [reports,employees,settings]=await Promise.all([Report.find(filter).sort({reportDate:-1}).limit(limit).select('-rows.mailEvents').lean(),Employee.find().sort({name:1}).lean(),Setting.load()]);
  const days=reports.map(rep=>{
    const rows=reportRows(rep,employees,settings,rep.reportDate,true).filter(r=>!r.missing||employees.some(e=>String(e._id)===r.employeeId&&e.joiningDate&&e.joiningDate<=rep.reportDate));
    return {reportDate:rep.reportDate,sourceFile:rep.sourceFile,source:rep.source||'file',uploadedAt:rep.uploadedAt,updatedAt:rep.updatedAt,trackerFetchedAt:rep.trackerFetchedAt||null,archivedAt:rep.archivedAt||null,
      trackerRefreshRequired:trackerRefreshRequired(rep,rep.reportDate),finalized:rep.finalized!==false,rows,summary:summarize(rows)};
  });
  return {days,thresholds:{activityThreshold:settings.activityThreshold,hoursThreshold:settings.hoursThreshold}};
}
async function buildHistory({limit=90}={}) {
  const data=await rangeData({limit});
  return {...data,days:data.days.map(({rows,summary,...day})=>({...day,...summary,emailed:summary.alreadySent}))};
}
async function buildMemberHistory(name,{limit=90}={}) {
  const data=await rangeData({limit:366});
  const points=data.days.flatMap(d=>d.rows.filter(r=>r.employeeId===name||r.name.toLowerCase()===String(name).toLowerCase()||r.displayName.toLowerCase()===String(name).toLowerCase()).map(r=>({...r,reportDate:d.reportDate}))).slice(0,limit).reverse();
  return {name,points,thresholds:data.thresholds,totals:{days:points.length,daysFlagged:points.filter(p=>p.flagged).length,
    emails:points.filter(p=>p.mailSent).length,avgActivity:avg(points.filter(p=>!p.absent).map(p=>p.activity).filter(Number.isFinite)),avgHours:avg(points.filter(p=>!p.absent).map(p=>p.hours).filter(Number.isFinite))}};
}
module.exports={buildDashboard,buildHistory,buildMemberHistory,isEmail,rangeData,reportRows,summarize};
