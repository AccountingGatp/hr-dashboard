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
function parseInput(file,opts) {
  let parsed;
  try{parsed=parseDays(file.buffer,opts);}catch(err){throw fail('Invalid report: '+err.message);}
  if(parsed.skipped.undatedRows)throw fail('The file contains '+parsed.skipped.undatedRows+' rows with missing or invalid dates. Correct the dates or choose the correct date format.');
  if(!parsed.hasDateColumn&&!opts.reportDate)throw fail('This file has no date column. Select the actual report date before previewing.');
  const days=parsed.days.map(d=>({reportDate:d.reportDate||opts.reportDate,rows:d.rows}));
  if(days.some(d=>!validDate(d.reportDate)||d.reportDate>dateKey()))throw fail('The file contains an invalid or future reporting date.');
  if(days.length>90||days.reduce((n,d)=>n+d.rows.length,0)>10000)throw fail('Split this upload into at most 90 dates / 10,000 employee rows.');
  return {days,sheetName:parsed.sheetName,sheetNames:parsed.sheetNames,skipped:parsed.skipped};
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
      const row={name:emp?.name||r.name,sourceName:r.name,employeeId:id,hours:validMeasure(r.hours,24)?r.hours:null,
        activity:validMeasure(r.activity,100)?r.activity:null,absent,timeText:r.timeText||'',
        dataIssues:[...new Set([...(r.dataIssues||[]),...(!validMeasure(r.hours,24)?['Invalid hours']:[]),...(!absent&&!validMeasure(r.activity,100)?['Invalid activity']:[])])],
        policy:dayPolicy(emp,settings,day.reportDate)};
      seen.set(k,row);out.push(row);
    }
    return {reportDate:day.reportDate,rows:out};
  });
  return {days:normalized,unknown:[...unknown.values()]};
}
async function prepare(file,opts) {
  const parsed=parseInput(file,opts);
  const [employees,settings]=await Promise.all([Employee.find().sort({name:1}).lean(),Setting.load()]);
  const normalized=normalizeDays(parsed.days,employees,settings);
  const lookup=employeeLookup(employees);
  const compare=[];
  for(const day of normalized.days){
    const previous=await Report.findOne({reportDate:day.reportDate}).lean();
    const incoming=new Set(day.rows.map(r=>r.employeeId||key(r.name)));
    const retained=(previous?.rows||[]).filter(r=>!incoming.has(r.employeeId||String(lookup.find(r)?._id||key(r.name))));
    if(previous?.source==='gatp_tracker')throw fail('This date is supplied by GATP Time Tracker. Use Fetch from GATP Tracker to update it.',409);
    if(previous?.archivedAt)throw fail('This date is in Trash. Restore it before uploading a corrected file, or fetch a fresh tracker report.',409);
    if(previous?.rows.some(r=>r.activityMailClaim||r.hoursMailClaim))throw fail('Resolve uncertain or in-progress emails for '+day.reportDate+' first.',409);
    compare.push({date:day.reportDate,version:version(previous),existing:previous?.rows.length||0,incoming:day.rows.length,retained:retained.map(r=>r.name),invalid:day.rows.filter(r=>r.dataIssues.length).length,
      rows:day.rows.map(r=>({name:r.name,hours:r.hours,activity:r.activity,dataIssues:r.dataIssues,exception:r.policy.exception})),
      missing:employees.filter(e=>!dayPolicy(e,settings,day.reportDate).exception&&!incoming.has(String(e._id))&&!retained.some(r=>String(lookup.find(r)?._id)===String(e._id))).map(e=>e.name)});
  }
  // Hash business data only; avoid raw Mongoose documents and volatile timestamps.
  const fingerprint=digest({days:normalized.days,unknown:normalized.unknown,compare:compare.map(({date,version,retained,missing})=>({date,version,retained,missing})),opts,file:digest(file.buffer),filename:file.originalname});
  return {parsed,normalized,compare,fingerprint,settings};
}
async function preview(file,body,actor) {
  const opts=options(body),p=await prepare(file,opts);
  return {sheet:p.parsed.sheetName,sheets:p.parsed.sheetNames,days:p.compare,unknown:p.normalized.unknown,duplicates:p.parsed.skipped.duplicatesIgnored,
    token:issue('import',{actor,fingerprint:p.fingerprint}),finalized:opts.finalized};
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
      const replaced=await saveReport(day.reportDate,file.originalname,rows,{merge:true,protectHistory:true,expectedVersion:p.compare.find(d=>d.date===day.reportDate).version,actor,finalized:opts.finalized,resolveEmployee:r=>lookup.find(r)?._id?.toString()});
      results.push({date:day.reportDate,status:replaced?'merged':'saved'});
      await audit(actor,'report.import',day.reportDate,{filename:file.originalname,rows:rows.length,replaced,finalized:opts.finalized});
    }catch(err){results.push({date:day.reportDate,status:'not saved',error:err.status?err.message:'Could not save this date. Existing records were retained.'});}
  }
  return {results,newMembers,ignoredMembers,savedDates:results.filter(r=>r.status!=='not saved').map(r=>r.date)};
}
module.exports={preview,commit,normalizeDays,parseInput,options,reviewDecisions};
