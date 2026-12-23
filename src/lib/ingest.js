// Shared normalized report ingestion. Future tracker API adapters can supply
// employeeId/externalId + ISO date + decimal hours and activity (0–100).
const Employee=require('../models/Employee');
const Report=require('../models/Report');
const Setting=require('../models/Setting');
const {parseDays}=require('./parse');
const {key,employeeLookup,validDate,dateKey,dayPolicy,validMeasure}=require('./policy');
const {saveReport,version}=require('./saveReport');
const {audit}=require('./audit');
const {digest,issue,read}=require('./approval');
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
function options(body) {
  const opts={sheet:typeof body.sheet==='string'&&body.sheet?body.sheet:undefined,reportDate:String(body.reportDate||''),hourUnit:body.hourUnit==='excel'?'excel':'hours',
    activityUnit:body.activityUnit==='fraction'?'fraction':'percent',dateOrder:body.dateOrder==='MDY'?'MDY':'DMY',
    finalized:body.finalized!=='false'};
  if(opts.reportDate&&!validDate(opts.reportDate))throw fail('Select a valid report date.');
  return opts;
}
function parseInput(file,opts,today=dateKey()) {
  let parsed;
  try{parsed=parseDays(file.buffer,opts);}catch(err){throw fail('Invalid report: '+err.message);}
  if(parsed.skipped.undatedRows)throw fail('The file contains '+parsed.skipped.undatedRows+' rows with missing or invalid dates. Correct the dates or choose the correct date format.');
  if(!parsed.hasDateColumn&&!opts.reportDate)throw fail('This file has no date column. Select the actual report date before previewing.');
  const matrix=parsed.format==='daily-matrix';
  const all=parsed.days.map(d=>({reportDate:d.reportDate||opts.reportDate,rows:d.rows}));
  if(all.some(d=>!validDate(d.reportDate)))throw fail('The file contains an invalid reporting date.');
  if(all.length>90||all.reduce((n,d)=>n+d.rows.length,0)>10000)throw fail('Split this upload into at most 90 dates / 10,000 employee rows.');
  const skippedFuture=all.filter(d=>d.reportDate>today);
  if(skippedFuture.some(d=>!matrix||d.rows.some(r=>r.hours!==0&&!r.blankDuration||r.dataIssues?.some(issue=>issue!=='Missing or invalid working hours'))))
    throw fail('The file contains future dates with recorded or invalid time. Correct the file before uploading.');
  const days=all.filter(d=>d.reportDate<=today).map(d=>({...d,
    finalized:opts.finalized&&(!matrix||d.reportDate<today),
    rows:d.rows.map(({blankDuration,...r})=>matrix&&d.reportDate===today?{...r,absent:false}:r)}));
  if(!days.length)throw fail('The daily report contains only future-date placeholders. Select a past or current reporting period.');
  return {days,format:parsed.format||'member-time',activityScope:parsed.activityScope||null,futureDates:skippedFuture.map(d=>d.reportDate),sheetName:parsed.sheetName,sheetNames:parsed.sheetNames,skipped:parsed.skipped};
}
function normalizeDays(days,employees,settings) {
  const lookup=employeeLookup(employees), unknown=new Map();
  const normalized=days.map(day=>{
    if(!validDate(day.reportDate)||day.reportDate>dateKey()||!Array.isArray(day.rows)||!day.rows.length)throw fail('Invalid report day.');
    const seen=new Map(),out=[];
    for(const r of day.rows){
      if(!r.name||typeof r.name!=='string'||r.name.length>250)throw fail('Invalid employee name in report.');
      const emp=lookup.find(r);
      if(!emp) {
        if((lookup.byName.has(key(r.name))&&lookup.byName.get(key(r.name))===null)||r.employeeId||r.externalId)throw fail('Ambiguous or unknown employee mapping: '+r.name);
        if(!unknown.has(key(r.name)))unknown.set(key(r.name),r.name);
      }
      const id=emp?String(emp._id):'';
      const k=id||key(r.name);
      if(seen.has(k)){
        seen.get(k).dataIssues.push('Multiple source names matched the same employee');
        continue;
      }
      const absent=r.absent===true&&r.hours===0&&!(r.dataIssues||[]).length;
      const activityUnavailable=r.activityUnavailable===true&&r.activity===null;
      const row={name:emp?.name||r.name,sourceName:r.name,employeeId:id,hours:validMeasure(r.hours,24)?r.hours:null,
        activity:validMeasure(r.activity,100)?r.activity:null,activityUnavailable,absent,timeText:r.timeText||'',
        dataIssues:[...new Set([...(r.dataIssues||[]),...(!validMeasure(r.hours,24)?['Invalid hours']:[]),...(!absent&&!activityUnavailable&&!validMeasure(r.activity,100)?['Invalid activity']:[])])],
        policy:dayPolicy(emp,settings,day.reportDate)};
      seen.set(k,row);out.push(row);
    }
    return {reportDate:day.reportDate,rows:out,...(day.finalized!==undefined?{finalized:day.finalized}:{})};
  });
  return {days:normalized,unknown:[...unknown.values()]};
}
async function prepare(file,opts) {
  const parsed=parseInput(file,opts);
  const [employees,settings]=await Promise.all([Employee.find().sort({name:1}).lean(),Setting.load()]);
  const previousByDate=new Map();
  const blockedDates=[];
  for(const day of parsed.days){
    const previous=await Report.findOne({reportDate:day.reportDate}).lean();
    previousByDate.set(day.reportDate,previous);
    // An explicit move to Trash allows a reviewed replacement, even if
    // the archived source was the tracker or a richer upload. Active reports
    // and uncertain delivery attempts remain protected.
    const reason=previous?.rows.some(r=>r.activityMailClaim||r.hoursMailClaim)?'Resolve uncertain or in-progress emails first.':
      !previous?.archivedAt&&previous?.source==='gatp_tracker'?'This date is supplied by GATP Time Tracker. Use Fetch from GATP Tracker to update it.':
      !previous?.archivedAt&&parsed.format==='daily-matrix'&&previous?.rows.some(r=>validMeasure(r.activity,100)&&!r.absent&&!r.activityUnavailable)&&
        (parsed.activityScope!=='daily'||day.rows.some(r=>r.dataIssues?.length||r.hours!==0&&!validMeasure(r.activity,100)))?
        'This date already contains daily activity. Upload a valid single-day Daily Report or full Time & activities report to update it.':'';
    // A multi-day daily report can include protected dates alongside valid
    // file-import dates. Preserve protected data and make the skip explicit.
    if(reason){
      if(parsed.format!=='daily-matrix')throw fail(reason,409);
      blockedDates.push({date:day.reportDate,reason});
    }
  }
  const blocked=new Set(blockedDates.map(d=>d.date));
  const normalized=normalizeDays(parsed.days.filter(d=>!blocked.has(d.reportDate)),employees,settings);
  const lookup=employeeLookup(employees);
  const compare=[];
  for(const day of normalized.days){
    const previous=previousByDate.get(day.reportDate);
    const incoming=new Set(day.rows.map(r=>r.employeeId||key(r.name)));
    const restoreFromTrash=!!previous?.archivedAt;
    const incomingNames=new Set(day.rows.map(r=>key(r.name)));
    const omitted=(previous?.rows||[]).filter(r=>!incoming.has(r.employeeId||String(lookup.find(r)?._id||key(r.name)))&&(!restoreFromTrash||!incomingNames.has(key(r.name))));
    const retained=restoreFromTrash?[]:omitted;
    compare.push({date:day.reportDate,finalized:day.finalized,version:version(previous),restoreFromTrash,omittedFromReplacement:restoreFromTrash?omitted.map(r=>r.name):[],existing:previous?.rows.length||0,incoming:day.rows.length,retained:retained.map(r=>r.name),invalid:day.rows.filter(r=>r.dataIssues.length).length,
      rows:day.rows.map(r=>({name:r.name,hours:r.hours,activity:r.activity,activityUnavailable:r.activityUnavailable,absent:r.absent,dataIssues:r.dataIssues,exception:r.policy.exception})),
      missing:employees.filter(e=>!dayPolicy(e,settings,day.reportDate).exception&&!incoming.has(String(e._id))&&!retained.some(r=>String(lookup.find(r)?._id)===String(e._id))).map(e=>e.name)});
  }
  // Hash business data only; avoid raw Mongoose documents and volatile timestamps.
  const fingerprint=digest({days:normalized.days,unknown:normalized.unknown,compare:compare.map(({date,version,retained,missing,restoreFromTrash,omittedFromReplacement})=>({date,version,retained,missing,restoreFromTrash,omittedFromReplacement})),blockedDates,activityScope:parsed.activityScope,futureDates:parsed.futureDates,opts,file:digest(file.buffer),filename:file.originalname});
  return {parsed,normalized,compare,fingerprint,settings,blockedDates};
}
async function preview(file,body,actor) {
  const opts=options(body),p=await prepare(file,opts);
  return {sheet:p.parsed.sheetName,sheets:p.parsed.sheetNames,days:p.compare,unknown:p.normalized.unknown,duplicates:p.parsed.skipped.duplicatesIgnored,
    format:p.parsed.format,activityScope:p.parsed.activityScope,futureDates:p.parsed.futureDates,blockedDates:p.blockedDates,token:issue('import',{actor,fingerprint:p.fingerprint}),finalized:opts.finalized};
}
// Decisions follow the signed preview's unique, ordered list of unknown names.
function reviewDecisions(raw,unknown) {
  if(raw===undefined&&unknown.length===0)return [];
  let decisions;
  try{decisions=typeof raw==='string'?JSON.parse(raw):null;}catch{throw fail('Invalid employee decisions. Preview the report again.');}
  if(!Array.isArray(decisions)||decisions.length!==unknown.length||decisions.some(d=>d!=='add'&&d!=='skip'))
    throw fail('Choose Add employee or Don’t add for every unmatched employee before saving.');
  return decisions;
}
async function commit(file,body,actor) {
  const opts=options(body),approval=read('import',body.token);
  if(!approval||approval.actor!==actor)throw fail('Preview the report again before saving.',409);
  const p=await prepare(file,opts);
  if(p.fingerprint!==approval.fingerprint)throw fail('File, employee mapping, settings or report changed. Preview again.',409);
  // Reject absent, incomplete or tampered decisions before mutating the roster or reports.
  if(!p.normalized.days.length)throw fail('No dates are available to import. Existing reports were left unchanged.',409);
  const decisions=reviewDecisions(body.employeeDecisions,p.normalized.unknown);
  const newMembers=[],ignoredMembers=[];
  for(const [i,name] of p.normalized.unknown.entries()){
    if(decisions[i]==='skip'){ignoredMembers.push(name);continue;}
    const lookupName=key(name);
    const result=await Employee.updateOne({lookupName},{$setOnInsert:{name,lookupName,email:'',status:'pending',exclude:/^hr$/i.test(name)}},{upsert:true});
    if(result.upsertedCount)newMembers.push(name);
  }
  if(newMembers.length||ignoredMembers.length)await audit(actor,'employee.import','Upload employee review',{added:newMembers,ignored:ignoredMembers});
  const employees=await Employee.find().sort({name:1}).lean(),lookup=employeeLookup(employees);
  const skippedKeys=new Set(ignoredMembers.map(key));
  const results=[];
  for(const day of p.normalized.days) {
    const rows=day.rows.map(r=>{
      if(r.employeeId||skippedKeys.has(key(r.sourceName)))return r;
      const emp=lookup.find(r);
      return {...r,employeeId:String(emp?._id||''),policy:dayPolicy(emp,p.settings,day.reportDate)};
    });
    try {
      const reviewed=p.compare.find(d=>d.date===day.reportDate);
      const restoredFromTrash=reviewed.restoreFromTrash;
      const replaced=await saveReport(day.reportDate,file.originalname,rows,{merge:!restoredFromTrash,restoreArchived:restoredFromTrash,protectHistory:true,expectedVersion:reviewed.version,actor,finalized:day.finalized,source:p.parsed.format==='daily-matrix'?'hubstaff_daily':'file',resolveEmployee:r=>lookup.find(r)?._id?.toString()});
      results.push({date:day.reportDate,status:restoredFromTrash?'restored':replaced?'merged':'saved'});
      await audit(actor,'report.import',day.reportDate,{filename:file.originalname,rows:rows.length,replaced,restoredFromTrash,finalized:day.finalized});
    }catch(err){results.push({date:day.reportDate,status:'not saved',error:err.status?err.message:'Could not save this date. Existing records were retained.'});}
  }
  return {results,newMembers,ignoredMembers,blockedDates:p.blockedDates,futureDates:p.parsed.futureDates,savedDates:results.filter(r=>r.status!=='not saved').map(r=>r.date)};
}
module.exports={preview,commit,normalizeDays,parseInput,options,reviewDecisions};
