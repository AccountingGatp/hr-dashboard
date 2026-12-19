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
 assert.equal(a.rows.length,0);assert.equal(a.unmatched.length,1);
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
 const empty=mapRows([],[employee],date,settings);assert.equal(empty.rows.length,0);assert.deepEqual(empty.missing,['HR Name']);
});
test('Hubstaff reports, archived reports, unresolved emails are protected',()=>{
 assert.throws(()=>checkPrevious({source:'file',rows:[]}),/protected/);
 assert.throws(()=>checkPrevious({source:'gatp_tracker',archivedAt:'2026-12-18',rows:[]}),/archived/);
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
