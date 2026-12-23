const {test}=require('node:test');
const assert=require('node:assert/strict');
const {dailyEmails,emailCounts,filterEmails}=require('../src/lib/emailView');
const {evaluateRow}=require('../src/lib/policy');
const date='2026-12-21',today='2026-12-23';
const settings={activityThreshold:40,hoursThreshold:8.5,emailsEnabled:true,activityEmailsEnabled:true,hoursEmailsEnabled:true};
const employee=(name,other={})=>({_id:name,name,email:name.toLowerCase()+'@example.com',status:'active',...other});
const row=(name,raw={},emp={},s=settings,report={finalized:true})=>evaluateRow({name,hours:7,activity:30,...raw},employee(name,emp),s,date,report,today);
const dashboard=rows=>({selectedDate:date,report:{reportDate:date,finalized:true},thresholds:settings,rows});

test('daily email centre combines reminder types and separates sent, ready, failed, held and skipped',()=>{
  const d=dashboard([
    row('Alice',{activityMailSent:true,activityMailSentAt:'2026-12-22T08:00:00Z'}),
    row('Ben',{hoursMailError:'SMTP rejected',activityMailClaim:'in-progress'}),
    row('Cara',{skips:{activity:{note:'Reviewed'}}},{excludeHours:true}),
    row('Dan',{hours:9,activity:70})
  ]);
  const entries=dailyEmails(d,date);
  assert.equal(entries.length,8);
  assert.deepEqual(emailCounts(entries),{all:6,ready:1,sent:1,held:2,failed:1,skipped:1,'not-required':2});
  const ready=filterEmails(entries,{filter:'ready'});
  assert.deepEqual(ready.map(x=>x.id),['hours:Alice']);
  assert.equal(ready[0].canReview,true);
  assert.deepEqual(filterEmails(entries,{filter:'sent'}).map(x=>x.id),['activity:Alice']);
  assert.equal(filterEmails(entries,{filter:'sent'})[0].canReview,false);
  assert.equal(filterEmails(entries,{filter:'failed'})[0].canReview,true);
  assert.equal(filterEmails(entries,{filter:'held'}).every(x=>!x.canReview),true);
  assert.deepEqual(filterEmails(entries,{kind:'hours',search:'ben'}).map(x=>x.id),['hours:Ben']);
  assert.equal(filterEmails(entries,{filter:'not-required'}).length,2);
});

test('changing the selected date never exposes mail statuses or selections from another date or Trash',()=>{
 const d=dashboard([row('Alice',{activityMailSent:true})]);
 assert.equal(dailyEmails(d,date).length,2);
 assert.deepEqual(dailyEmails(d,'2026-12-22'),[]);
 assert.deepEqual(dailyEmails({...d,selectedDate:'2026-12-22'},date),[]);
 assert.deepEqual(dailyEmails({...d,report:{...d.report,reportDate:'2026-12-22'}},date),[]);
 assert.deepEqual(dailyEmails({...d,report:null},date),[]);
 assert.deepEqual(dailyEmails({...d,report:{...d.report,archivedAt:'2026-12-23'}},date),[]);
});

test('hours-only, absent, missing, paused, draft and sent history remain accurately classified',()=>{
 const d=dashboard([
   row('HoursOnly',{activity:null,activityUnavailable:true}),
   row('Absent',{hours:0,activity:null,absent:true}),
   row('Missing',{missing:true,hours:null,activity:null}),
   row('Paused',{}, {exclude:true}),
   row('Draft',{}, {},settings,{finalized:false}),
   row('ArchivedDelivery',{hours:9,activity:70,hoursMailSent:true}, {status:'inactive'})
 ]);
 const items=dailyEmails(d,date);
 const get=(n,k)=>items.find(e=>e.row.name===n&&e.kind===k);
 assert.equal(get('HoursOnly','activity').state,'Activity unavailable');
 assert.equal(get('HoursOnly','hours').state,'Ready');
 assert.equal(get('Absent','activity').category,'not-required');
 assert.equal(get('Absent','hours').category,'not-required');
 assert.equal(get('Missing','hours').state,'Review data');
 assert.equal(get('Paused','hours').state,'Paused');
 assert.equal(get('Draft','hours').canReview,false);
 assert.equal(get('ArchivedDelivery','hours').state,'Sent');
 assert.equal(get('ArchivedDelivery','hours').canReview,false);
});
