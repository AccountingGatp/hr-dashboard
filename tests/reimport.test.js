const {test}=require('node:test');
const assert=require('node:assert/strict');
const {preview,commit}=require('../src/lib/ingest');
const Employee=require('../src/models/Employee');
const Report=require('../src/models/Report');
const ReportRevision=require('../src/models/ReportRevision');
const Setting=require('../src/models/Setting');
const Audit=require('../src/models/AuditEvent');
const {dateKey}=require('../src/lib/policy');

const day=(offset)=>dateKey(new Date(Date.now()+offset*86400000));
const dates=[day(-2),day(-1),day(0)],future=day(1);
const employee={_id:'e1',name:'Sample Person',status:'active',lookupName:'sample person'};
const oldRow={name:employee.name,employeeId:employee._id,hours:9,activity:60,hoursMailSent:true,mailEvents:[{kind:'hours',status:'sent'}]};
const orphan={name:'Other Person',employeeId:'e2',hours:8,activity:45};
const file={originalname:'daily.csv',buffer:Buffer.from('Organization,Time Zone,Member,'+dates.join(',')+','+future+',Total worked,Activity\nSample,Asia/Kolkata,Sample Person,7:00:00,8:00:00,1:00:00,0:00:00,16:00:00,44%\n')};
function harness(t){
 const saved=new Map(),revisions=[],audits=[];
 let seq=0;const stamp=()=>new Date(Date.now()+ ++seq);
 const env=process.env.SESSION_SECRET;process.env.SESSION_SECRET='offline-reimport-test';
 t.after(()=>{if(env===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=env;});
 t.mock.method(Employee,'find',()=>({sort:()=>({lean:async()=>[employee]})}));
 t.mock.method(Setting,'load',async()=>({hoursThreshold:8.5,activityThreshold:40}));
 t.mock.method(Report,'findOne',({reportDate})=>({lean:async()=>structuredClone(saved.get(reportDate)||null)}));
 t.mock.method(Report,'create',async r=>{assert.ok(!saved.has(r.reportDate));saved.set(r.reportDate,{...structuredClone(r),_id:r.reportDate,updatedAt:stamp()});});
 t.mock.method(Report,'updateOne',async(filter,update)=>{
   const r=saved.get(filter._id);
   if(!r||+r.updatedAt!==+filter.updatedAt||r.rows.some(row=>row.activityMailClaim||row.hoursMailClaim))return {matchedCount:0};
   Object.assign(r,structuredClone(update.$set),{updatedAt:stamp()});return {matchedCount:1};
 });
 t.mock.method(ReportRevision,'updateOne',async(_filter,update)=>{revisions.push(structuredClone(update.$setOnInsert));return {upsertedCount:1};});
 t.mock.method(Audit,'create',async r=>audits.push(structuredClone(r)));
 const store=(reportDate,source,rows,archived=true)=>saved.set(reportDate,{_id:reportDate,reportDate,source,rows:structuredClone(rows),archivedAt:archived?stamp():null,updatedAt:stamp(),finalized:true});
 return {saved,revisions,audits,store,stamp};
}

test('same multi-date upload restores deleted tracker and daily dates with exact replacement and protected history',async t=>{
 const {saved,revisions,audits,store}=harness(t);
 store(dates[1],'gatp_tracker',[oldRow,orphan]);
 store(dates[2],'hubstaff_daily',[{...oldRow,hours:0.5,activity:null,activityUnavailable:true}]);
 const before=structuredClone(saved);
 const p=await preview(file,{},'admin');
 assert.deepEqual(p.days.map(d=>d.date),dates);
 assert.deepEqual(p.days.map(d=>d.restoreFromTrash),[false,true,true]);
 assert.deepEqual(p.days[1].omittedFromReplacement,['Other Person']);
 assert.deepEqual(p.days[1].retained,[]);
 assert.deepEqual(p.futureDates,[future]);
 assert.deepEqual(p.blockedDates,[]);
 assert.deepEqual(saved,before);
 assert.equal(revisions.length,0);
 const result=await commit(file,{token:p.token},'admin');
 assert.deepEqual(result.savedDates,dates);
 assert.deepEqual(result.results.map(r=>r.status),['saved','restored','restored']);
 for(const [i,date] of dates.entries()){
   const r=saved.get(date);assert.equal(r.archivedAt||null,null);assert.equal(r.rows.length,1);
   assert.equal(r.rows[0].hours,[7,8,1][i]);assert.equal(r.rows[0].activityUnavailable,true);
   assert.equal(r.rows[0].activity,null);assert.equal(r.finalized,i!==2);assert.equal(r.source,'hubstaff_daily');
 }
 assert.equal(saved.get(dates[1]).rows[0].hoursMailSent,true);
 assert.deepEqual(saved.get(dates[1]).rows[0].mailEvents,oldRow.mailEvents);
 assert.equal(revisions.length,2);assert.deepEqual(revisions[0].report,before.get(dates[1]));assert.deepEqual(revisions[1].report,before.get(dates[2]));
 assert.deepEqual(audits.map(a=>a.details.restoredFromTrash),[false,true,true]);
 await assert.rejects(commit(file,{token:p.token},'admin'),/report changed/i);
});

test('active sources, uncertain emails, and omitted delivery history remain protected',async t=>{
 const {saved,revisions,store,stamp}=harness(t);
 store(dates[0],'gatp_tracker',[oldRow],false);
 store(dates[1],'file',[oldRow],false);
 store(dates[2],'hubstaff_daily',[{...oldRow,hoursMailClaim:'in-progress'}]);
 const before=structuredClone(saved);
 let p=await preview(file,{},'admin');
 assert.equal(p.days.length,0);
 assert.deepEqual(p.blockedDates.map(d=>d.date),dates);
 assert.match(p.blockedDates[0].reason,/GATP Time Tracker/);
 assert.match(p.blockedDates[1].reason,/daily activity/);
 assert.match(p.blockedDates[2].reason,/in-progress emails/);
 await assert.rejects(commit(file,{token:p.token},'admin'),/No dates/);
 assert.deepEqual(saved,before);
 store(dates[1],'file',[oldRow,{...orphan,hoursMailSent:true}]);
 p=await preview(file,{},'admin');
 assert.deepEqual(p.days[0].omittedFromReplacement,['Other Person']);
 const archivedBefore=structuredClone(saved);
 const rejected=await commit(file,{token:p.token},'admin');
 assert.deepEqual(rejected.savedDates,[]);
 assert.match(rejected.results[0].error,/omits a person already emailed/);
 assert.deepEqual(saved,archivedBefore);assert.equal(revisions.length,0);
 // Archive changes after approval invalidate the signed preview.
 saved.get(dates[1]).archivedAt=null;saved.get(dates[1]).updatedAt=stamp();
 await assert.rejects(commit(file,{token:p.token},'admin'),/report changed/i);
});

test('single-date Time & activities upload restores an archived report',async t=>{
 const {saved,store,revisions}=harness(t);
 store(dates[0],'file',[oldRow,orphan]);
 const report={originalname:'time.csv',buffer:Buffer.from('Member,Time,Activity\nSample Person,7:30:00,55%\n')};
 const body={reportDate:dates[0]};
 const p=await preview(report,body,'admin');assert.equal(p.days[0].restoreFromTrash,true);
 const r=await commit(report,{...body,token:p.token},'admin');
 assert.deepEqual(r.savedDates,[dates[0]]);assert.equal(r.results[0].status,'restored');
 assert.equal(saved.get(dates[0]).archivedAt,null);assert.equal(saved.get(dates[0]).rows.length,1);
 assert.equal(saved.get(dates[0]).rows[0].hours,7.5);assert.equal(saved.get(dates[0]).rows[0].activity,55);
 assert.equal(revisions.length,1);
});

test('single-day date-column report restores daily efficiency to an existing hours-only report without deleting reminder history',async t=>{
 const {saved,store,revisions}=harness(t);
 const date=dates[1];
 store(date,'hubstaff_daily',[{...oldRow,hours:8,activity:null,activityUnavailable:true},orphan],false);
 const single=(activity,total='8:00:00')=>({originalname:'one-day.csv',buffer:Buffer.from('Organization,Time Zone,Member,'+date+',Total worked,Activity\nSample,Asia/Kolkata,Sample Person,8:00:00,'+total+','+activity+'\n')});
 const p=await preview(single('32%'),{},'admin');
 assert.equal(p.activityScope,'daily');assert.equal(p.days.length,1);assert.equal(p.days[0].rows[0].activity,32);assert.equal(p.days[0].rows[0].activityUnavailable,false);
 const commitResult=await commit(single('32%'),{token:p.token},'admin');
 assert.deepEqual(commitResult.savedDates,[date]);assert.equal(commitResult.results[0].status,'merged');
 const r=saved.get(date);assert.equal(r.rows[0].activity,32);assert.equal(r.rows[0].activityUnavailable,false);assert.equal(r.rows[0].hoursMailSent,true);
 assert.deepEqual(r.rows[0].mailEvents,oldRow.mailEvents);assert.equal(r.rows.length,2);assert.equal(revisions.length,1);
 const corrected=await preview(single('35%'),{},'admin');assert.equal(corrected.days.length,1);assert.equal(corrected.days[0].rows[0].activity,35);
 const malformed=await preview(single('35%','9:00:00'),{},'admin');assert.equal(malformed.days.length,0);assert.match(malformed.blockedDates[0].reason,/already contains daily activity/);
 const weekly=await preview(file,{},'admin');assert.equal(weekly.blockedDates[0].date,date);assert.match(weekly.blockedDates[0].reason,/already contains daily activity/);
 assert.equal(saved.get(date).rows[0].activity,32);
});
