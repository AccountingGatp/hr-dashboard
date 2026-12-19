const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mapRows,checkPrevious,readConfig,fetchTracker}=require('../src/lib/trackerImport');
const date='2026-12-18',settings={hoursThreshold:8.5,activityThreshold:40};
const id='12345678-1234-1234-1234-123456789abc';
const employee={_id:'e1',name:'HR Name',email:'staff@gatpsolutions.com',status:'active',externalId:''};
const row={tracker_id:id,email:'staff@gatpsolutions.com',name:'Tracker Name',tracked_seconds:28800,measured_seconds:28800,active_seconds:12960,inactive_seconds:7200,has_open_entry:false,has_overlap:false};
test('matches company email, includes inactive zero in weighted activity, preserves HR name',()=>{
 const m=mapRows([row],[employee],date,settings);
 assert.equal(m.rows.length,1); assert.equal(m.rows[0].employeeId,'e1');assert.equal(m.rows[0].name,'HR Name');
 assert.equal(m.rows[0].hours,8);assert.equal(m.rows[0].activity,45);assert.equal(m.mapped[0].inactiveSeconds,7200);assert.equal(m.unmatched.length,0);
});
test('never matches by name; ambiguous or conflicting email/id requires verification',()=>{
 const a=mapRows([{...row,email:'unmatched@gatpsolutions.com',name:employee.name}],[employee],date,settings);
 assert.equal(a.rows.length,1);assert.equal(a.rows[0].absent,true);assert.equal(a.unmatched.length,1);
 assert.equal(mapRows([row],[employee,{...employee,_id:'e2'}],date,settings).unmatched.length,1);
 assert.equal(mapRows([row],[{...employee,externalId:'99999999-1234-1234-1234-123456789abc'}],date,settings).unmatched.length,1);
 assert.throws(()=>mapRows([row,row],[employee],date,settings),/duplicate tracker identity/);
});
test('invalid metrics, open sessions, overlapping and missing measurements never look healthy',()=>{
 assert.throws(()=>mapRows([{...row,active_seconds:30000}],[employee],date,settings),/Invalid tracker measurement/);
 for(const patch of [{has_open_entry:true},{has_overlap:true},{measured_seconds:20000}]){
  const m=mapRows([{...row,...patch}],[employee],date,settings);assert.ok(m.rows[0].dataIssues.length>0);
 }
 const manual=mapRows([{...row,active_seconds:0,inactive_seconds:28800}],[employee],date,settings);
 assert.equal(manual.rows[0].activity,0);assert.equal(manual.rows[0].hours,8);
 const empty=mapRows([],[employee],date,settings);assert.equal(empty.rows.length,1);assert.equal(empty.rows[0].hours,0);assert.equal(empty.rows[0].activity,null);assert.equal(empty.rows[0].absent,true);assert.deepEqual(empty.absent,['HR Name']);
});
test('Hubstaff reports, archived reports, unresolved emails are protected',()=>{
 assert.throws(()=>checkPrevious({source:'file',rows:[]}),/protected/);
 assert.doesNotThrow(()=>checkPrevious({source:'gatp_tracker',archivedAt:'2026-12-18',rows:[]}));
 assert.doesNotThrow(()=>checkPrevious({source:'file',archivedAt:'2026-12-18',rows:[]}));
 assert.throws(()=>checkPrevious({source:'gatp_tracker',archivedAt:'2026-12-18',rows:[{hoursMailClaim:'yes'}]}),/uncertain/);
 assert.throws(()=>checkPrevious({source:'gatp_tracker',rows:[{hoursMailClaim:'yes'}]}),/uncertain/);
 assert.doesNotThrow(()=>checkPrevious({source:'gatp_tracker',rows:[]}));
});
test('connection only accepts restricted role and verified TLS; parameterized date, no writes',async()=>{
 const u='postgresql://gatp_hr_reader.abc:example@aws-1-eu-west-1.pooler.supabase.com:6543/postgres';
 assert.equal(readConfig(u).ssl.rejectUnauthorized,true);
 assert.throws(()=>readConfig(u.replace('gatp_hr_reader','postgres')),/Invalid dedicated/);
 assert.throws(()=>readConfig(u+'?sslmode=disable'),/Invalid dedicated/);
 const old=process.env.GATP_TRACKER_READ_URL;process.env.GATP_TRACKER_READ_URL=u;
 let ended=false;
 class Client {constructor(c){assert.equal(c.ssl.rejectUnauthorized,true)}async connect(){}async query(sql,args){assert.equal(sql,'select * from private.hr_tracker_daily_read($1::date)');assert.deepEqual(args,[date]);return {rows:[{...row,tracked_seconds:'28800.000'}]}}async end(){ended=true}}
 try{const r=await fetchTracker(date,Client);assert.equal(r[0].tracked_seconds,28800);assert.equal(ended,true);}
 finally{if(old===undefined)delete process.env.GATP_TRACKER_READ_URL;else process.env.GATP_TRACKER_READ_URL=old;}
});

test('same-date refresh replaces the daily snapshot, preserves deliveries, rejects stale preview and retains other dates',async(t)=>{
 const {preview,commit}=require('../src/lib/trackerImport');
 const Report=require('../src/models/Report'),Revision=require('../src/models/ReportRevision'),Employee=require('../src/models/Employee'),Setting=require('../src/models/Setting'),Audit=require('../src/models/AuditEvent'),pg=require('pg');
 const saved=new Map(),revisions=[],events=[];
 const earlierDate='2026-12-17';
 saved.set(earlierDate,{_id:'other',reportDate:earlierDate,source:'file',rows:[{name:'Unrelated',hours:4}],updatedAt:new Date('2026-12-17T12:00:00Z')});
 const unrelated=structuredClone(saved.get(earlierDate));
 let latest={...row,tracked_seconds:18000,measured_seconds:18000,active_seconds:9000,inactive_seconds:3600};
 let tick=0;
 const stamp=()=>new Date(1800000000000+(++tick)*1000);
 const restoreEnv=Object.fromEntries(['GATP_TRACKER_READ_URL','SESSION_SECRET','GATP_TRACKER_CA'].map(k=>[k,process.env[k]]));
 process.env.GATP_TRACKER_READ_URL='postgresql://gatp_hr_reader.test:example@aws-1-eu-west-1.pooler.supabase.com:6543/postgres';
 process.env.SESSION_SECRET='offline-regression-test-secret';
 process.env.GATP_TRACKER_CA='test-certificate';
 t.after(()=>{for(const [k,v] of Object.entries(restoreEnv)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
 const originalClient=pg.Client;t.after(()=>{pg.Client=originalClient});pg.Client=class {constructor(config){assert.equal(config.ssl.rejectUnauthorized,true);assert.equal(config.ssl.ca,'test-certificate')}async connect(){}async query(sql,args){assert.equal(sql,'select * from private.hr_tracker_daily_read($1::date)');assert.deepEqual(args,[date]);return {rows:[structuredClone(latest)]}}async end(){}};
 t.mock.method(Employee,'find',()=>({sort:()=>({lean:async()=>[employee]})}));
 t.mock.method(Setting,'load',async()=>settings);
 t.mock.method(Report,'findOne',filter=>({lean:async()=>{const r=saved.get(filter.reportDate);return r?structuredClone(r):null}}));
 t.mock.method(Report,'create',async changes=>{assert.ok(!saved.has(changes.reportDate));saved.set(changes.reportDate,{...structuredClone(changes),_id:'tracker-date',updatedAt:stamp()})});
 t.mock.method(Report,'updateOne',async(filter,update)=>{const r=saved.get(date);assert.equal(filter._id,r._id);assert.deepEqual(filter.updatedAt,r.updatedAt);saved.set(date,{...r,...structuredClone(update.$set),updatedAt:stamp()});return {matchedCount:1}});
 t.mock.method(Revision,'updateOne',async(_filter,update)=>{revisions.push(structuredClone(update.$setOnInsert));return {matchedCount:1}});
 t.mock.method(Audit,'create',async event=>{events.push(event)});
 const first=await preview(date,'admin');
 assert.equal(first.replacing,false);assert.equal(first.rows[0].hours,5);
 const firstSave=await commit(first.token,'admin');
 assert.equal(firstSave.replaced,false);assert.equal(saved.get(date).rows.length,1);assert.equal(saved.get(date).rows[0].hours,5);assert.equal(saved.get(date).finalized,true);
 // Simulate an independent HR delivery-history update before later fetches.
 const prior=saved.get(date);prior.rows[0].activityMailSent=true;prior.rows[0].mailEvents=[{kind:'activity',sentAt:'2026-12-18T12:00:00Z'}];prior.updatedAt=stamp();
 const stale=await preview(date,'admin');assert.equal(stale.replacing,true);
 latest={...row,tracked_seconds:21600,measured_seconds:21600,active_seconds:12960,inactive_seconds:3600};
 const second=await preview(date,'admin');
 assert.equal(second.rows[0].hours,6);assert.equal(second.rows[0].activity,60);
 assert.equal(new Date(second.previousFetchedAt).toISOString(),first.fetchedAt);
 const secondSave=await commit(second.token,'admin');
 assert.equal(secondSave.replaced,true);
 const current=saved.get(date);assert.equal(current.rows.length,1);assert.equal(current.rows[0].hours,6);assert.equal(current.rows[0].activity,60);assert.equal(current.rows[0].activityMailSent,true);assert.equal(current.rows[0].mailEvents.length,1);assert.equal(current.trackerFetchedAt.toISOString(),second.fetchedAt);
 assert.equal(revisions.length,1);assert.equal(revisions[0].report.rows[0].hours,5);assert.equal(revisions[0].report.rows[0].activityMailSent,true);
 assert.deepEqual(saved.get(earlierDate),unrelated);
 await assert.rejects(commit(stale.token,'admin'),/report has changed/i);assert.equal(saved.get(date).rows[0].hours,6);assert.equal(events.length,2);
 // Trashing a report does not delete audit/delivery history. A deliberate
 // fresh fetch reactivates just the selected date and keeps that history.
 current.archivedAt=stamp();current.updatedAt=stamp();
 const trashed=await preview(date,'admin');assert.equal(trashed.fromTrash,true);
 latest={...row,tracked_seconds:25200,measured_seconds:25200,active_seconds:15120,inactive_seconds:3600};
 const fresh=await preview(date,'admin');assert.equal(fresh.fromTrash,true);assert.equal(fresh.rows[0].hours,7);
 const restored=await commit(fresh.token,'admin');assert.equal(restored.restoredFromTrash,true);
 assert.equal(saved.get(date).archivedAt,null);assert.equal(saved.get(date).rows[0].hours,7);assert.equal(saved.get(date).rows[0].activityMailSent,true);
 assert.equal(saved.get(date).finalized,true);assert.equal(revisions.length,2);assert.ok(revisions[1].report.archivedAt);
 assert.deepEqual(saved.get(earlierDate),unrelated);
 await assert.rejects(commit(trashed.token,'admin'),/report has changed/i);assert.equal(events.length,3);assert.ok(events.every(e=>e.details.finalized===true));
});

test('new tracker employee classification rejects duplicate identities and name aliases',()=>{
 const missing=mapRows([row],[],date,settings);
 assert.equal(missing.unmatched[0].canAdd,true);
 const alias={...employee,name:'Other Name',email:'other@gatpsolutions.com',aliases:['tracker name']};
 assert.equal(mapRows([row],[alias],date,settings).unmatched[0].canAdd,false);
 const another={...row,tracker_id:'99999999-1234-1234-1234-123456789abc',name:'Different Name'};
 assert.equal(mapRows([row,another],[],date,settings).unmatched.every(r=>!r.canAdd),true);
 assert.throws(()=>mapRows([{...row,tracked_seconds:-1}],[],date,settings),/Invalid tracker measurement/);
});

test('inline employee add uses signed tracker identity, refreshes preview and preserves HR report until commit',async(t)=>{
 const {preview,addEmployee,commit}=require('../src/lib/trackerImport'),Report=require('../src/models/Report'),Employee=require('../src/models/Employee'),Setting=require('../src/models/Setting'),Audit=require('../src/models/AuditEvent'),pg=require('pg');
 const roster=[],events=[];let saved=null,reads=0;
 const env=Object.fromEntries(['GATP_TRACKER_READ_URL','SESSION_SECRET'].map(k=>[k,process.env[k]]));
 process.env.GATP_TRACKER_READ_URL='postgresql://gatp_hr_reader.test:example@aws-1-eu-west-1.pooler.supabase.com:6543/postgres';process.env.SESSION_SECRET='offline-inline-add-test';
 t.after(()=>{for(const [k,v] of Object.entries(env)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
 const originalClient=pg.Client;t.after(()=>{pg.Client=originalClient});pg.Client=class{async connect(){} async query(){reads++;return {rows:[row]}} async end(){}};
 t.mock.method(Employee,'find',()=>({sort:()=>({lean:async()=>structuredClone(roster)})}));
 t.mock.method(Employee,'create',async e=>{assert.ok(/^[a-f0-9]{24}$/.test(e._id));assert.ok(!roster.some(r=>r.lookupName===e.lookupName||r.externalId===e.externalId));roster.push(structuredClone(e));return e;});
 t.mock.method(Setting,'load',async()=>settings);
 t.mock.method(Report,'findOne',()=>({lean:async()=>saved}));
 t.mock.method(Report,'create',async r=>{saved=structuredClone(r)});
 t.mock.method(Audit,'create',async r=>events.push(r));
 const initial=await preview(date,'admin');
 assert.equal(initial.rows.length,0);assert.equal(initial.token,null);assert.ok(initial.employeeReviewToken);assert.equal(initial.unmatched[0].canAdd,true);assert.equal(roster.length,0);
 await assert.rejects(addEmployee(initial.employeeReviewToken,id,'another-admin'),/Fetch the report/);
 await assert.rejects(addEmployee(initial.employeeReviewToken+'tamper',id,'admin'),/Fetch the report/);
 await assert.rejects(addEmployee(initial.employeeReviewToken,'99999999-1234-1234-1234-123456789abc','admin'),/already matched or conflicts/);
 assert.equal(roster.length,0);assert.equal(saved,null);
 const result=await addEmployee(initial.employeeReviewToken,id,'admin');
 assert.equal(roster.length,1);assert.equal(roster[0].email,row.email);assert.equal(roster[0].name,row.name);assert.equal(roster[0].externalId,id);assert.equal(roster[0].status,'pending');
 assert.equal(result.preview.fetchedAt,initial.fetchedAt);assert.equal(result.preview.unmatched.length,0);assert.equal(result.preview.rows[0].hours,8);assert.equal(result.preview.rows[0].policy.exception,'Pending verification');assert.ok(result.preview.token);assert.equal(saved,null);assert.equal(reads,1);
 await assert.rejects(addEmployee(initial.employeeReviewToken,id,'admin'),/mappings or rules changed/);
 assert.equal(roster.length,1);
 await commit(result.preview.token,'admin');
 assert.equal(saved.rows.length,1);assert.equal(saved.rows[0].hours,8);assert.equal(saved.rows[0].employeeId,roster[0]._id);assert.equal(saved.finalized,true);
 assert.equal(events[0].action,'employee.create');assert.equal(events[1].action,'report.import');
});

test('no tracked time is absent but open zero-time sessions and genuine working time at zero activity are not',()=>{
 const off={...employee,_id:'e2',name:'On Leave',email:'leave@gatpsolutions.com',leaves:[{date,fraction:1}]};
 const inactive={...employee,_id:'e3',name:'Inactive',email:'inactive@gatpsolutions.com',status:'inactive'};
 const pending={...employee,_id:'e4',name:'Pending',email:'pending@gatpsolutions.com',status:'pending'};
 const future={...employee,_id:'e5',name:'Future hire',email:'future@gatpsolutions.com',joiningDate:'2026-12-19'};
 const zero={...row,tracked_seconds:0,measured_seconds:0,active_seconds:0,inactive_seconds:0};
 const m=mapRows([zero],[employee,off,inactive,pending,future],date,settings);
 assert.deepEqual(m.absent,['HR Name']);assert.equal(m.rows.length,1);assert.deepEqual(m.rows[0].dataIssues,[]);
 const open=mapRows([{...zero,has_open_entry:true}],[employee],date,settings);
 assert.equal(open.rows[0].absent,false);assert.ok(open.rows[0].dataIssues.length>0);
 assert.deepEqual(mapRows([{...row,active_seconds:0}],[employee],date,settings).absent,[]);
 assert.throws(()=>mapRows([{...zero,active_seconds:10}],[employee],date,settings),/Invalid tracker measurement/);
 assert.deepEqual(mapRows([],[employee],date,{...settings,holidays:[{date}]}).absent,[]);
});

test('all-absent fetch saves without tracked rows, overwrite correctly restores worked hours and preserves prior sent history',async(t)=>{
 const {preview,commit}=require('../src/lib/trackerImport'),Report=require('../src/models/Report'),Revision=require('../src/models/ReportRevision'),Employee=require('../src/models/Employee'),Setting=require('../src/models/Setting'),Audit=require('../src/models/AuditEvent'),pg=require('pg');
 const env=Object.fromEntries(['GATP_TRACKER_READ_URL','SESSION_SECRET'].map(k=>[k,process.env[k]]));
 process.env.GATP_TRACKER_READ_URL='postgresql://gatp_hr_reader.test:example@aws-1-eu-west-1.pooler.supabase.com:6543/postgres';process.env.SESSION_SECRET='offline-absent-test';
 t.after(()=>{for(const [k,v] of Object.entries(env)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
 let latest=[],saved=null,tick=0;const revisions=[];
 const originalClient=pg.Client;t.after(()=>{pg.Client=originalClient});pg.Client=class{async connect(){}async query(){return {rows:structuredClone(latest)}}async end(){}};
 t.mock.method(Employee,'find',()=>({sort:()=>({lean:async()=>[employee]})}));
 t.mock.method(Setting,'load',async()=>settings);
 t.mock.method(Report,'findOne',()=>({lean:async()=>saved?structuredClone(saved):null}));
 const stamp=()=>new Date(1800000000000+(++tick)*1000);
 t.mock.method(Report,'create',async r=>{saved={...structuredClone(r),_id:'date',updatedAt:stamp()}});
 t.mock.method(Report,'updateOne',async(_filter,update)=>{saved={...saved,...structuredClone(update.$set),updatedAt:stamp()};return {matchedCount:1}});
 t.mock.method(Revision,'updateOne',async(_filter,update)=>{revisions.push(update.$setOnInsert);return {matchedCount:1}});
 t.mock.method(Audit,'create',async()=>{});
 const first=await preview(date,'admin');assert.ok(first.token);assert.deepEqual(first.absent,['HR Name']);assert.equal(saved,null);
 await commit(first.token,'admin');assert.equal(saved.rows[0].absent,true);assert.equal(saved.rows[0].hours,0);
 latest=[row];const worked=await preview(date,'admin');assert.equal(worked.replacing,true);assert.equal(worked.absent.length,0);
 await commit(worked.token,'admin');assert.equal(saved.rows[0].absent,false);assert.equal(saved.rows[0].hours,8);
 saved.rows[0].hoursMailSent=true;saved.rows[0].mailEvents=[{kind:'hours',status:'sent'}];saved.updatedAt=stamp();
 latest=[];const again=await preview(date,'admin');await commit(again.token,'admin');
 assert.equal(saved.rows[0].absent,true);assert.equal(saved.rows[0].hoursMailSent,true);assert.equal(saved.rows[0].mailEvents.length,1);assert.equal(revisions.length,2);
});
