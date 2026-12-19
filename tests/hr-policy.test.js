const {test}=require('node:test');
const assert=require('node:assert/strict');
const XLSX=require('xlsx');
const {parseDays,toHours,toPercent,toDateKey}=require('../src/lib/parse');
const {evaluateRow,dayPolicy,employeeLookup,validDate}=require('../src/lib/policy');
const {normalizeDays,parseInput,options,reviewDecisions}=require('../src/lib/ingest');
const {issue,read,digest}=require('../src/lib/approval');
const date='2026-12-15',today='2026-12-18',settings={hoursThreshold:8.5,activityThreshold:40};
const base={_id:'e1',name:'Test Employee',lookupName:'test employee',email:'test@example.com',status:'active'};
const raw={name:base.name,hours:6,activity:30};
const evaluate=(emp=base,s=settings,r=raw,report={},d=date)=>evaluateRow(r,emp,s,d,report,today);
test('Import parses decimals, explicit Excel units, fractions and genuine zero values',()=>{
  assert.equal(toHours('1.5'),1.5);assert.equal(toHours(0.0625,'[h]:mm:ss'),1.5);
  assert.equal(toHours('0.0625','','excel'),1.5);assert.equal(toHours('8:30:00'),8.5);
  assert.equal(toPercent(1),1);assert.equal(toPercent(0.4,'0%'),40);assert.equal(toPercent('0.4','','fraction'),40);
  assert.equal(toPercent('0%'),0);assert.equal(toHours('0'),0);
  for(const bad of ['N/A','',-1,25,'8:99','1:xy',Infinity])assert.equal(toHours(bad),null);
  for(const bad of ['N/A','',-1,101,Infinity])assert.equal(toPercent(bad),null);
  const ws=XLSX.utils.aoa_to_sheet([['Member','Time','Activity','Date'],['Example',0.0625,0.4,date]]);
  ws.B2.z='[h]:mm:ss';ws.C2.z='0%';
  const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,'Test');
  const row=parseDays(XLSX.write(wb,{type:'buffer',bookType:'xlsx'})).days[0].rows[0];
  assert.equal(row.hours,1.5);assert.equal(row.activity,40);assert.deepEqual(row.dataIssues,[]);
});
test('Invalid calendar dates are rejected, date format is explicit, missing metrics are held',()=>{
  assert.equal(validDate('2026-02-31'),false);assert.equal(toDateKey('12/17/2026','MDY'),'2026-12-17');
  assert.equal(toDateKey('12/17/2026','DMY'),'');
  const bad={buffer:Buffer.from('Member,Time,Activity,Date\nTest Employee,2,35%,2026-02-31\n'),originalname:'bad.csv'};
  assert.throws(()=>parseInput(bad,options({})),/Invalid report/);
  const missingDate={buffer:Buffer.from('Member,Time,Activity\nTest Employee,2,N/A\n'),originalname:'undated.csv'};
  assert.throws(()=>parseInput(missingDate,options({})),/no date column/);
  const result=parseInput(missingDate,options({reportDate:date}));
  assert.equal(result.days[0].rows[0].activity,null);assert.ok(result.days[0].rows[0].dataIssues.length);
});
test('Duplicate rows are held, project rows are time-weighted, aliases resolve safely',()=>{
  const dup=parseDays(Buffer.from('Member,Time,Activity\nTest Employee,1.5,40%\nTest Employee,2,50%\n'));
  assert.ok(dup.days[0].rows[0].dataIssues.some(s=>s.includes('Duplicate')));
  const grouped=parseDays(Buffer.from('Member,Project,Time,Activity\nTest Employee,A,1,20%\nTest Employee,B,3,60%\n'));
  assert.equal(grouped.days[0].rows[0].hours,4);assert.equal(grouped.days[0].rows[0].activity,50);
  const employee={...base,name:'New Name',lookupName:'new name',aliases:['test employee']};
  assert.equal(employeeLookup([employee]).find(raw)._id,'e1');
  const normalized=normalizeDays([{reportDate:date,rows:[raw,{...raw,name:'New Name'}]}],[employee],settings);
  assert.equal(normalized.days[0].rows.length,1);assert.ok(normalized.days[0].rows[0].dataIssues.length);
  assert.equal(normalizeDays([{reportDate:date,rows:[{...raw,name:'Unknown'}]}],[employee],settings).unknown[0],'Unknown');
});
test('Global and per-person commands are independent and preserve statistical review',()=>{
  assert.equal(evaluate().pendingActivity,true);assert.equal(evaluate().pendingHours,true);
  assert.equal(evaluate(base,{...settings,emailsEnabled:false}).flagged,true);
  assert.equal(evaluate(base,{...settings,emailsEnabled:false}).sendable,false);
  assert.equal(evaluate(base,{...settings,activityEmailsEnabled:false}).pendingActivity,false);
  assert.equal(evaluate(base,{...settings,activityEmailsEnabled:false}).pendingHours,true);
  assert.equal(evaluate({...base,excludeActivity:true}).pendingActivity,false);
  assert.equal(evaluate({...base,excludeHours:true}).pendingHours,false);
  assert.equal(evaluate({...base,exclude:true}).flagged,true);
  assert.equal(evaluate({...base,pauseUntil:'2026-12-20'}).sendable,false);
  assert.equal(evaluate({...base,email:''}).missingEmail,true);
});
test('Inactive, pending, missing, draft, holiday and leave cannot be accidentally emailed',()=>{
  for(const employee of [{...base,status:'inactive'},{...base,status:'pending'},{...base,joiningDate:'2026-12-16'},{...base,leavingDate:date},{...base,leaves:[{date,fraction:1}]}])assert.equal(evaluate(employee).sendable,false);
  assert.equal(evaluate(base,{...settings,holidays:[{date}]}).sendable,false);
  assert.equal(evaluate(base,{...settings,workdays:[]}).sendable,false);
  assert.equal(evaluate(base,settings,{...raw,missing:true,hours:null,activity:null}).flagged,false);
  assert.equal(evaluate(base,settings,{...raw,activity:null}).sendable,false);
  assert.equal(evaluate(base,settings,{...raw,hours:36}).sendable,false);
  assert.equal(evaluate(base,settings,raw,{finalized:false}).sendable,false);
  assert.equal(evaluate(base,settings,raw,{archivedAt:new Date()}).sendable,false);
  assert.equal(evaluate(base,settings,raw,{},today).sendable,false);
  assert.equal(evaluate(base,settings,raw,{finalized:true},today).sendable,false);
  assert.equal(evaluate(base,settings,{...raw,dataIssues:['Open tracker session']},{finalized:true},date).sendable,false);
});
test('Individual thresholds, historical snapshots, half-days and corrected calendar exceptions',()=>{
  const emp={...base,hoursThreshold:6,activityThreshold:30};
  assert.equal(evaluate(emp).flagged,false);
  const half={...base,leaves:[{date,fraction:.5}]};
  assert.equal(evaluate(half).hoursThreshold,4.25);assert.equal(evaluate(half).lowHours,false);
  const snapshot=dayPolicy(base,settings,date);
  const old=evaluate(base,{hoursThreshold:7,activityThreshold:25},{...raw,policy:snapshot});
  assert.equal(old.hoursThreshold,8.5);assert.equal(old.activityThreshold,40);assert.equal(old.lowActivity,true);
  assert.equal(evaluate(half,settings,{...raw,policy:snapshot}).lowHours,false);
  const holidayPolicy=dayPolicy(base,{...settings,holidays:[{date}]},date);
  assert.equal(evaluate(base,settings,{...raw,policy:holidayPolicy}).flagged,true);
  assert.equal(evaluate({...base,status:'inactive'},settings,{...raw,policy:snapshot}).flagged,true);
  assert.equal(evaluate({...base,status:'inactive'},settings,{...raw,policy:snapshot}).sendable,false);
});
test('Sent or claimed reminders cannot be sent again; skips only block their kind',()=>{
  const sent=evaluate(base,settings,{...raw,activityMailSent:true});
  assert.equal(sent.pendingActivity,false);assert.equal(sent.pendingHours,true);assert.equal(sent.activityState,'Sent');
  const old=evaluate(base,settings,{...raw,mailSent:true});assert.equal(old.pendingActivity,false);assert.equal(old.pendingHours,false);
  const claim=evaluate(base,settings,{...raw,activityMailClaim:'test'});assert.equal(claim.pendingActivity,false);assert.equal(claim.activityState,'Verification required');
  const skip=evaluate(base,settings,{...raw,skips:{activity:{note:'reviewed'}}});assert.equal(skip.activityState,'Skipped');assert.equal(skip.pendingHours,true);
});
test('Approval tokens bind exact scope and data, expire and reject tampering',()=>{
  process.env.SESSION_SECRET='offline-tests-not-a-production-secret';
  const payload={actor:'hr',fingerprint:digest({date,rows:[raw]})},token=issue('import',payload);
  assert.deepEqual(read('import',token),payload);assert.equal(read('mail',token),null);assert.equal(read('import',token+'x'),null);assert.equal(read('import',issue('import',payload,-10)),null);
  assert.notEqual(digest({date,rows:[raw]}),digest({date,rows:[{...raw,hours:7}]}));
});

test('Employee review requires one explicit choice per unique unmatched name',()=>{
  const unknown=['A','B'];
  for(const invalid of [undefined,'[]','not-json','["add"]','["add","skip","skip"]','["add","unknown"]','{"0":"add","1":"skip"}'])assert.throws(()=>reviewDecisions(invalid,unknown),/employee decisions|Choose Add employee/);
  assert.deepEqual(reviewDecisions('["add","skip"]',unknown),['add','skip']);
  assert.deepEqual(reviewDecisions(undefined,[]),[]);
  const r=evaluateRow({name:'Skipped person',hours:1,activity:10},null,settings,date,{},today);
  assert.equal(r.employeeStatus,'unmatched');assert.equal(r.sendable,false);assert.equal(r.exception,'Unmatched employee');
});
test('Legacy bulk audit IDs are summarized and newer names are preserved, without rewriting records',()=>{
  const {describeAudit}=require('../src/lib/auditDisplay');
  const a='a'.repeat(24),b='b'.repeat(24),c='c'.repeat(24);
  const old={action:'employee.bulk',subject:[a,b,c].join(','),details:{count:2,patch:{exclude:true,status:'inactive'}}};
  const map=new Map([[a,'Example One'],[b,'Example Two']]);
  const display=describeAudit(old,map);
  assert.equal(display.subject,'3 employees');assert.deepEqual(display.people,['Example One','Example Two']);assert.equal(display.unresolved,1);assert.match(display.summary,/2 updated.*Employee emails: Off.*Employment status: Inactive/);
  assert.equal(old.subject,[a,b,c].join(','));
  const recent=describeAudit({action:'employee.bulk',subject:'1 employees',details:{employeeIds:[a],employees:[{id:a,name:'Original Name'}],count:1,patch:{exclude:false}}},map);
  assert.equal(recent.subject,'1 employee');assert.deepEqual(recent.people,['Original Name']);assert.match(recent.summary,/Employee emails: On/);
  assert.equal(describeAudit({action:'employee.update',subject:a,details:{after:{manager:'Manager A'}}},map).subject,'Example One');
  assert.equal(describeAudit({action:'employee.import',subject:'Upload employee review',details:{added:['A'],ignored:['B']}}).summary,'1 added for verification · 1 not added');
});

test('absence is not low hours or low activity; no reminder can be approved, including already-emailed corrections',()=>{
 const absent={...raw,hours:0,activity:null,absent:true};
 const r=evaluate(base,settings,absent,{source:'gatp_tracker',finalized:true});
 assert.equal(r.absent,true);assert.deepEqual(r.dataIssues,[]);assert.equal(r.flagged,false);assert.equal(r.sendable,false);assert.equal(r.sendableActivity,false);assert.equal(r.sendableHours,false);assert.equal(r.hold,'No tracked time — no reminders');
 assert.equal(evaluate(base,settings,absent,{finalized:true},today).sendable,false);
 const sent=evaluate(base,settings,{...absent,hoursMailSent:true});
 assert.equal(sent.hoursMailSent,true);assert.equal(sent.sendable,false);
 const leave=evaluate({...base,leaves:[{date,fraction:1}]},settings,absent);
 assert.equal(leave.absent,false);assert.equal(leave.exception,'Full-day leave');assert.equal(leave.sendable,false);
 const working=evaluate(base,settings,{...raw,hours:4,activity:0});
 assert.equal(working.absent,false);assert.equal(working.pendingActivity,true);assert.equal(working.pendingHours,true);
 const {summarize,reportRows}=require('../src/lib/evaluate');
 const s=summarize([r,working]);assert.equal(s.absent,1);assert.equal(s.members,1);assert.equal(s.avgHours,4);assert.equal(s.avgActivity,0);assert.equal(s.missingData,0);
 const saved=reportRows({source:'gatp_tracker',rows:[absent]},[base],settings,date);assert.equal(saved[0].absent,true);assert.equal(saved[0].sendable,false);
});
