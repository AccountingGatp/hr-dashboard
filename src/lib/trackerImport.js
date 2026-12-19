// On-demand, server-only GATP tracker integration. No schedule, no SMTP
// calls, no tracker credentials or screenshots returned to the browser.
const Employee=require('../models/Employee');
const Report=require('../models/Report');
const Setting=require('../models/Setting');
const {normalizeDays}=require('./ingest');
const {validDate,dateKey,dayPolicy,key,isEmail}=require('./policy');
const {saveReport,version}=require('./saveReport');
const {audit}=require('./audit');
const {issue,read,digest}=require('./approval');
const SOURCE='gatp_tracker';
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const emailKey=value=>String(value||'').trim().toLowerCase();
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function validateDate(date) {
  if(typeof date!=='string'||!validDate(date)||date<'2020-01-01'||date>dateKey())throw fail('Choose a valid report date.');
  if((process.env.REPORT_TIMEZONE||'Asia/Kolkata')!=='Asia/Kolkata')throw fail('Tracker integration requires the HR timezone Asia/Kolkata.',409);
}
function configured(){return !!process.env.GATP_TRACKER_READ_URL;}
function readConfig(value) {
  let u;try{u=new URL(value);}catch{throw fail('Tracker integration is not configured. Contact IT.',409);}
  if(!['postgres:','postgresql:'].includes(u.protocol)||!u.host||u.pathname!=='/postgres'||u.search||u.hash||
    !/^gatp_hr_reader(?:\.[a-z0-9]+)?$/.test(decodeURIComponent(u.username))||!u.password||
    !(/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(u.hostname)||/^db\.[a-z0-9]+\.supabase\.co$/.test(u.hostname)))throw fail('Invalid dedicated tracker connection configuration.',409);
  return {host:u.hostname,port:Number(u.port||5432),user:decodeURIComponent(u.username),password:decodeURIComponent(u.password),database:'postgres',ssl:{rejectUnauthorized:true,...(process.env.GATP_TRACKER_CA?{ca:process.env.GATP_TRACKER_CA}: {})},connectionTimeoutMillis:8000,query_timeout:20000};
}
async function fetchTracker(date,ClientClass) {
  validateDate(date);
  if(!configured())throw fail('GATP Tracker connection is not configured. Contact IT.',409);
  const conf=readConfig(process.env.GATP_TRACKER_READ_URL);
  const Client=ClientClass||require('pg').Client;
  const client=new Client(conf);
  try {
    await client.connect();
    const result=await client.query('select * from private.hr_tracker_daily_read($1::date)',[date]);
    if(!Array.isArray(result.rows)||result.rows.length>=1000)throw fail('Too many tracker records or invalid response.',409);
    return result.rows.map(r=>({...r,...Object.fromEntries(['tracked_seconds','measured_seconds','active_seconds','inactive_seconds'].map(k=>[k,typeof r[k]==='string'&&/^\d+(?:\.\d+)?$/.test(r[k])?Number(r[k]):r[k]]))}));
  }catch(err){if(err.status)throw err;console.error('[tracker] read-only query failed:',err.code||err.name);throw fail('Tracker is unavailable. No report was changed. Contact IT if the problem continues.',409);}
  finally{await client.end().catch(()=>{});}
}
function mapRows(raw,employees,date,settings) {
  const mapped=[],unmatched=[],seen=new Set(),seenTracker=new Set(),emailCounts=new Map(),nameCounts=new Map();
  // Validate every tracker row before offering an employee-add action.
  const parsed=raw.map(r=>{
    const trackerId=String(r?.tracker_id||'').toLowerCase(),email=emailKey(r?.email),name=String(r?.name||email).trim().replace(/\s+/g,' ');
    if(!uuid.test(trackerId)||!isEmail(email)||!email.endsWith('@gatpsolutions.com')||!name||name.length>250||seenTracker.has(trackerId))throw fail('Invalid or duplicate tracker identity.',409);
    seenTracker.add(trackerId);emailCounts.set(email,(emailCounts.get(email)||0)+1);nameCounts.set(key(name),(nameCounts.get(key(name))||0)+1);
    const total=r.tracked_seconds,measured=r.measured_seconds,active=r.active_seconds,inactive=r.inactive_seconds;
    const number=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0;
    if(![total,measured,active,inactive].every(number)||measured>total+0.01||active>measured+0.01||inactive>measured+0.01||typeof r.has_open_entry!=='boolean'||typeof r.has_overlap!=='boolean')throw fail('Invalid tracker measurement.',409);
    return {r,trackerId,email,name,total,measured,active,inactive};
  });
  for(const {r,trackerId,email,name,total,measured,active,inactive} of parsed){
    const byEmail=employees.filter(e=>emailKey(e.email)===email),byId=employees.filter(e=>String(e.externalId||'').toLowerCase()===trackerId);
    const emp=byId.length===1?byId[0]:byEmail.length===1?byEmail[0]:null;
    const nameConflict=employees.some(e=>[e.name,e.lookupName,...(e.aliases||[])].some(n=>key(n)===key(name)));
    const duplicateEmail=emailCounts.get(email)>1;
    if(duplicateEmail||!emp||byEmail.length>1||byId.length>1||(byEmail.length&&String(byEmail[0]._id)!==String(emp._id))||
      (byId.length&&emailKey(emp.email)&&emailKey(emp.email)!==email)||
      (uuid.test(String(emp.externalId||''))&&String(emp.externalId).toLowerCase()!==trackerId)||seen.has(String(emp._id))){
      const canAdd=!duplicateEmail&&!byEmail.length&&!byId.length&&!nameConflict&&nameCounts.get(key(name))===1;
      const reason=canAdd?'Not in HR directory':duplicateEmail?'Multiple tracker accounts share this email':nameConflict&&!byEmail.length&&!byId.length?'An HR employee has this name or alias; verify their email or tracker ID':nameCounts.get(key(name))>1?'Multiple tracker accounts share this name; review their HR identities':'Conflicting or non-unique HR email or tracker ID';
      unmatched.push({trackerId,email,name,canAdd,reason});continue;
    }
    seen.add(String(emp._id));
    const zeroTime=total===0&&!r.has_open_entry&&!r.has_overlap;
    const issues=[];
    if(r.has_open_entry)issues.push('Open tracker session — refresh after it stops');
    if(r.has_overlap||total>86400)issues.push('Overlapping tracker intervals — review in tracker');
    const incomplete=total-measured>Math.max(5,total*0.01);
    if(!zeroTime&&(incomplete||!measured))issues.push('Incomplete activity measurement — refresh after synchronization');
    const hrRow={name,employeeId:String(emp._id),hours:total<=86400?total/3600:null,activity:measured&&!incomplete&&!r.has_overlap?Math.min(100,Math.round(100*active/measured)):null,absent:zeroTime,timeText:'',dataIssues:issues};
    mapped.push({row:hrRow,trackerId,email,inactiveSeconds:inactive});
  }
  // A successful daily query is an attendance snapshot. Include expected HR
  // employees omitted by the tracker aggregate (no recorded time), not people
  // on leave, holidays, inactive or pending. Persist the snapshot on confirmation.
  for(const emp of employees){
    if(seen.has(String(emp._id))||dayPolicy(emp,settings,date).exception)continue;
    mapped.push({row:{name:emp.name,employeeId:String(emp._id),hours:0,activity:null,absent:true,timeText:'',dataIssues:[]},trackerId:null,email:emailKey(emp.email),inactiveSeconds:0});
  }
  const normalized=mapped.length?normalizeDays([{reportDate:date,rows:mapped.map(x=>x.row)}],employees,settings).days[0].rows:[];
  return {rows:normalized,unmatched,mapped,absent:normalized.filter(r=>r.absent&&!r.policy.exception).map(r=>r.name)};
}
function checkPrevious(previous) {
  if(previous&&!previous.archivedAt&&previous.source!==SOURCE)throw fail('This date already has a Hubstaff/file report. It is protected; choose a tracker-only date.',409);
  if(previous?.rows?.some(r=>r.activityMailClaim||r.hoursMailClaim))throw fail('Resolve in-progress or uncertain emails before refreshing this date.',409);
}
const fingerprint=mapped=>digest({rows:mapped.rows,unmatched:mapped.unmatched,absent:mapped.absent});
function buildPreview({date,actor,raw,previous,employees,settings,fetchedAt}){
  const mapped=mapRows(raw,employees,date,settings);
  const snapshot={actor,date,raw,fetchedAt,expectedVersion:version(previous),fingerprint:fingerprint(mapped)};
  return {date,source:SOURCE,fetchedAt,replacing:!!previous,fromTrash:!!previous?.archivedAt,previousSource:previous?.source||null,previousFetchedAt:previous?.trackerFetchedAt||previous?.uploadedAt||null,rows:mapped.rows.map((r,i)=>({...r,inactiveSeconds:mapped.mapped[i].inactiveSeconds})),unmatched:mapped.unmatched,absent:mapped.absent,
    existing:previous?.rows.length||0,token:mapped.rows.length&&!mapped.unmatched.length?issue('tracker-import',snapshot):null,
    employeeReviewToken:mapped.unmatched.some(r=>r.canAdd)?issue('tracker-employee-add',snapshot):null};
}
async function preview(date,actor) {
  validateDate(date);
  const previous=await Report.findOne({reportDate:date}).lean();checkPrevious(previous);
  const [raw,employees,settings]=await Promise.all([fetchTracker(date),Employee.find().sort({name:1}).lean(),Setting.load()]);
  return buildPreview({date,actor,raw,previous,employees,settings,fetchedAt:new Date().toISOString()});
}
async function addEmployee(token,trackerId,actor) {
  const p=read('tracker-employee-add',token);
  if(!p||p.actor!==actor||typeof trackerId!=='string'||!uuid.test(trackerId))throw fail('Fetch the report again before adding the employee.',409);
  validateDate(p.date);
  const [previous,employees,settings]=await Promise.all([Report.findOne({reportDate:p.date}).lean(),Employee.find().sort({name:1}).lean(),Setting.load()]);
  checkPrevious(previous);
  if(version(previous)!==p.expectedVersion)throw fail('The report changed. Fetch again.',409);
  const mapped=mapRows(p.raw,employees,p.date,settings);
  if(fingerprint(mapped)!==p.fingerprint)throw fail('Employee mappings or rules changed. Fetch again.',409);
  const candidate=mapped.unmatched.find(r=>r.trackerId===trackerId.toLowerCase()&&r.canAdd);
  if(!candidate)throw fail('This account is already matched or conflicts with an HR employee. Review the employee directory.',409);
  // A deterministic Mongo ID makes parallel/replayed additions of the same
  // tracker identity fail closed, in addition to the existing unique name index.
  let added;
  try{added=await Employee.create({_id:digest('gatp-tracker-employee:'+candidate.trackerId).slice(0,24),name:candidate.name,lookupName:key(candidate.name),email:candidate.email,externalId:candidate.trackerId,status:'pending'});}
  catch(err){if(err.code===11000)throw fail('An HR employee with this name or tracker ID already exists. Fetch again.',409);throw err;}
  await audit(actor,'employee.create',String(added._id),{name:candidate.name,source:'GATP Time Tracker',status:'pending'});
  const current=await Employee.find().sort({name:1}).lean();
  return {employee:{name:candidate.name,email:candidate.email,status:'pending'},preview:buildPreview({date:p.date,actor,raw:p.raw,previous,employees:current,settings,fetchedAt:p.fetchedAt})};
}
async function commit(token,actor) {
  const p=read('tracker-import',token);
  if(!p||p.actor!==actor)throw fail('Fetch and review the tracker data again before saving.',409);
  validateDate(p.date);
  const [previous,employees,settings]=await Promise.all([Report.findOne({reportDate:p.date}).lean(),Employee.find().sort({name:1}).lean(),Setting.load()]);
  checkPrevious(previous);
  if(version(previous)!==p.expectedVersion)throw fail('The report has changed. Fetch again.',409);
  const mapped=mapRows(p.raw,employees,p.date,settings);
  if(mapped.unmatched.length||!mapped.rows.length||fingerprint(mapped)!==p.fingerprint)throw fail('Employee mappings or rules changed. Fetch again.',409);
  if(previous?.rows?.some(old=>mapped.rows.some(r=>old.name===r.name&&old.employeeId&&old.employeeId!==r.employeeId)))throw fail('Employee mapping conflicts with the saved report. Review the employee directory.',409);
  // Confirmation saves directly to active HR reports. Today's data and
  // incomplete or invalid measurements remain ineligible for emails under policy.
  // Preserve prior versions and mail events.
  await saveReport(p.date,'GATP Time Tracker',mapped.rows,{source:SOURCE,merge:false,protectHistory:true,expectedVersion:p.expectedVersion,actor,finalized:true,restoreArchived:!!previous?.archivedAt,trackerFetchedAt:p.fetchedAt||new Date().toISOString()});
  await audit(actor,'report.import',p.date,{filename:'GATP Time Tracker',rows:mapped.rows.length,replaced:!!previous,restoredFromTrash:!!previous?.archivedAt,finalized:true});
  return {ok:true,date:p.date,count:mapped.rows.length,absent:mapped.absent.length,replaced:!!previous,restoredFromTrash:!!previous?.archivedAt,fetchedAt:p.fetchedAt||null};
}
module.exports={configured,validateDate,readConfig,fetchTracker,mapRows,checkPrevious,preview,addEmployee,commit};
