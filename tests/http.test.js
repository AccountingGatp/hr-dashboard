const {test} = require('node:test');
const assert = require('node:assert/strict');
const stub=(rel,value)=>{ const id=require.resolve(rel);require.cache[id]={id,filename:id,loaded:true,exports:value}; };

test('HTTP smoke test: app assets, protected routes, login, isolated upload and logout', async () => {
  Object.assign(process.env,{ADMIN_USER:'test-hr',ADMIN_PASS:'TestPass9',SESSION_SECRET:'test-secret-offline-12345678901234567890123456',SMTP_USER:'private@example.com',SMTP_HOST:'smtp.example.com',SMTP_PASS:'test-only'});
  const {hashPassword}=require('../src/lib/auth');
  const admins = require('../src/models/Admin');
  const admin = {username: 'test-hr',...hashPassword(process.env.ADMIN_PASS),_id:'admin-id',save:async()=>{}};
  admins.init=async()=>{};
  admins.updateOne=async()=>({matchedCount:1});
  admins.findOne=async()=>admin;
  stub('../src/db',{connect:async()=>({connected:true}),dbState:()=>({connected:true})});
  let attempts=0;
  stub('../src/models/LoginAttempt',{init:async()=>{},findOneAndUpdate:async()=>({count:++attempts})});
  let rows=[], employees=[], report=null, otherReports=[], auditEvents=[], revisions=[], mailCalls=[];
  stub('../src/models/AuditEvent',{init:async()=>{},create:async(e)=>{auditEvents.push({...e,_id:'audit'+auditEvents.length,at:new Date()})},find:()=>({sort:()=>({limit:()=>({lean:async()=>auditEvents})})})});
  stub('../src/models/ReportRevision',{init:async()=>{},updateOne:async(f,u)=>{revisions.push(structuredClone(u.$setOnInsert));return {matchedCount:1}}});
  stub('../src/models/Employee',{
    init:async()=>{}, countDocuments:async()=>employees.length,
    find:(f={})=>({select:()=>({lean:async()=>employees.filter(e=>!f._id||f._id.$in.includes(e._id))}),sort:()=>({lean:async()=>employees})}),
    updateMany:async(f,u)=>{let modifiedCount=0;for(const e of employees.filter(e=>f._id.$in.includes(e._id))){Object.assign(e,u.$set);modifiedCount++}return {modifiedCount}},
    updateOne:async(filter,op)=>{if(employees.some(e=>e.lookupName===filter.lookupName))return {upsertedCount:0};employees.push({...op.$setOnInsert,_id:(employees.length+1).toString(16).padStart(24,'0')});return {upsertedCount:1};},
  });
  const get=(o,k)=>k.split('.').reduce((v,p)=>v?.[p],o);
  const equal=(a,b)=>a instanceof Date||b instanceof Date?String(a)===String(b):a===b;
  const matches=(r,f)=>Object.entries(f).every(([k,v])=>{
    const val=get(r,k);
    if(k==='$or')return v.some(q=>matches(r,q));
    if(v&&typeof v==='object'&&!(v instanceof Date)){
      if('$exists' in v)return (val!==undefined)===v.$exists;
      if('$ne' in v)return !equal(val,v.$ne);
      if('$in' in v)return v.$in.some(x=>x===null?val==null:equal(val,x));
      if('$gte' in v||'$lte' in v)return (v.$gte===undefined||val>=v.$gte)&&(v.$lte===undefined||val<=v.$lte);
    }
    return v===null?val==null:equal(val,v);
  });
  const setPath=(o,k,v)=>{const parts=k.split('.');const last=parts.pop();for(const p of parts)o=o[p]??=( {} );o[last]=v};
  const withRowDefaults=r=>({mailSent:false,activityMailSent:false,hoursMailSent:false,...r});
  const updateReport=async(filter,op)=>{
    if(!report||!matches(report,Object.fromEntries(Object.entries(filter).filter(([k])=>k!=='rows'))))return {matchedCount:0};
    const row=filter.rows?.$elemMatch?report.rows.find(r=>matches(r,filter.rows.$elemMatch)):null;
    if(filter.rows?.$elemMatch&&!row)return {matchedCount:0};
    if(filter.rows?.$not&&report.rows.some(r=>r.activityMailClaim||r.hoursMailClaim))return {matchedCount:0};
    for(const [k,v] of Object.entries(op.$set||{}))k.startsWith('rows.$.')?setPath(row,k.slice(7),v):setPath(report,k,v);
    for(const [k,v] of Object.entries(op.$push||{})){const target=k.startsWith('rows.$.')?row:report,field=k.startsWith('rows.$.')?k.slice(7):k;setPath(target,field,[...(get(target,field)||[]),v]);}
    if(op.$set?.rows)report.rows=report.rows.map(withRowDefaults);report.updatedAt=new Date(Date.now()+Math.random()*1000);rows=report.rows;return {matchedCount:1};
  };
  stub('../src/models/Report',{
    init:async()=>{},create:async(r)=>{report={...r,rows:r.rows.map(withRowDefaults),_id:'testReport',updatedAt:new Date()};rows=report.rows;return report;},
    findOne:(filter={})=>{const get=()=>structuredClone([report,...otherReports].filter(Boolean).filter(r=>matches(r,filter)).sort((a,b)=>b.reportDate.localeCompare(a.reportDate))[0]||null);return {lean:async()=>get(),sort:()=>({lean:async()=>get()})}},
    updateOne:updateReport,
    find:(filter={})=>{const result=()=>[report,...otherReports].filter(Boolean).filter(r=>matches(r,filter)).sort((a,b)=>b.reportDate.localeCompare(a.reportDate)).map(r=>structuredClone(r));const query={select:()=>query,sort:()=>query,limit:()=>query,lean:async()=>result()};return query;},
  });
  const Setting=require('../src/models/Setting');
  Setting.init=async()=>{};
  const settings={activityThreshold:40,hoursThreshold:8.5,ccEmails:'',templates:Setting.DEFAULT_TEMPLATES,save:async()=>{}};
  Setting.load=async()=>settings;
  const mailer=require('../src/lib/mailer');stub('../src/lib/mailer',{...mailer,sendEmail:async(payload)=>{mailCalls.push(payload);return 'mock-smtp-message-id'}});
  const app=require('../server');
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const base='http://127.0.0.1:'+server.address().port;
  try {
    let res=await fetch(base+'/');assert.equal(res.status,200);assert.match(await res.text(),/Daily Efficiency Review/);
    res=await fetch(base+'/app.js');assert.equal(res.status,200);
    res=await fetch(base+'/api/status');assert.equal(res.status,200);const status=await res.json();assert.equal(status.user,null);assert.equal(status.smtp.user,'');assert.equal(status.mailFrom,'');assert.match(res.headers.get('cache-control'),/no-store/);
    assert.equal((await fetch(base+'/api/dashboard')).status,401);
    assert.equal((await fetch(base+'/api/report/2026-12-12',{method:'DELETE'})).status,401);
    for(const route of ['preview','commit','employee/add'])assert.equal((await fetch(base+'/api/tracker/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,401);
    assert.equal((await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://wrong.example'},body:'{}'})).status,403);
    const login=async(password)=>fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:admin.username,password})});
    assert.equal((await login('wrong')).status,401);
    res=await login(process.env.ADMIN_PASS);assert.equal(res.status,200);const cookie=res.headers.get('set-cookie').split(';')[0];assert.match(cookie,/defr_session=/);
    const headers={Cookie:cookie};
    assert.equal((await fetch(base+'/api/auth/password',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({currentPassword:process.env.ADMIN_PASS,newPassword:''})})).status,400);
    assert.equal((await fetch(base+'/api/auth/password',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({currentPassword:process.env.ADMIN_PASS,newPassword:'NewPass8'})})).status,200);
    assert.equal((await login(process.env.ADMIN_PASS)).status,401);
    assert.equal((await login('NewPass8')).status,200);
    assert.equal((await fetch(base+'/api/dashboard',{headers})).status,200);
    const invalid=new FormData();invalid.append('file',new Blob(['bad contents']),'bad.txt');
    assert.equal((await fetch(base+'/api/upload',{method:'POST',headers,body:invalid})).status,400);
    const form=new FormData();form.append('file',new Blob(['Member,Time,Activity,Date\nExample Person,7:30:00,37%,2026-12-12\nIgnored Person,2:00:00,10%,2026-12-12\n']),'hubstaff.csv');
    assert.equal((await fetch(base+'/api/upload',{method:'POST',headers,body:form})).status,409);
    res=await fetch(base+'/api/upload/preview',{method:'POST',headers,body:form});assert.equal(res.status,200);
    const preview=await res.json();assert.equal(preview.days[0].date,'2026-12-12');assert.equal(employees.length,0);
    form.append('token',preview.token);
    assert.deepEqual(preview.unknown,['Example Person','Ignored Person']);
    assert.equal(preview.days[0].rows[1].exception,'Unmatched employee');
    // Without every explicit choice, neither employee records nor reports are written.
    assert.equal((await fetch(base+'/api/upload',{method:'POST',headers,body:form})).status,400);
    assert.equal(employees.length,0);assert.equal(report,null);
    for(const invalid of ['not json','[]','["add"]','["add","invalid"]','["add","skip","add"]']){
      form.set('employeeDecisions',invalid);
      assert.equal((await fetch(base+'/api/upload',{method:'POST',headers,body:form})).status,400);
      assert.equal(employees.length,0);assert.equal(report,null);
    }
    form.set('employeeDecisions',JSON.stringify(['add','skip']));
    res=await fetch(base+'/api/upload',{method:'POST',headers,body:form});assert.equal(res.status,200);const result=await res.json();assert.deepEqual(result.savedDates,['2026-12-12']);assert.equal(rows[0].hours,7.5);assert.equal(employees.length,1);assert.equal(employees[0].status,'pending');assert.deepEqual(result.newMembers,['Example Person']);assert.deepEqual(result.ignoredMembers,['Ignored Person']);assert.equal(rows.find(r=>r.name==='Ignored Person').employeeId,'');assert.equal(rows.find(r=>r.name==='Ignored Person').policy.exception,'Unmatched employee');
    assert.equal((await fetch(base+'/api/mail/send',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({date:'2026-12-12',kind:'activity',names:['Example Person']})})).status,400);
    res=await fetch(base+'/api/mail/preview',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({date:'2026-12-12',kind:'activity',names:['Example Person']})});assert.equal(res.status,200);assert.equal((await res.json()).previews.length,0);
    res=await fetch(base+'/api/mail/preview',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({date:'2026-12-12',kind:'hours',names:['Ignored Person']})});
    assert.equal(res.status,200);assert.equal((await res.json()).previews.length,0);assert.equal(mailCalls.length,0);
    res=await fetch(base+'/api/upload',{method:'POST',headers,body:form});assert.equal(res.status,409);
    // A verified employee can be reviewed, but stale approval tokens never send
    // to changed recipients or bypass a later global pause.
    employees[0].status='active';employees[0].email='person@example.com';
    const post=async(path,body)=>fetch(base+path,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const patch=async(path,body)=>fetch(base+path,{method:'PATCH',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const mailReq={date:'2026-12-12',kind:'activity',names:['Example Person']};
    const reviewed=async()=>{let r=await post('/api/mail/preview',mailReq);assert.equal(r.status,200);const p=await r.json();assert.equal(p.previews.length,1);return p.previews[0].approval};
    let approval=await reviewed();
    employees[0].email='changed@example.com';
    let delivery=await (await post('/api/mail/send',{date:mailReq.date,kind:mailReq.kind,approvals:[approval]})).json();
    assert.equal(delivery.skipped.length,1);assert.equal(mailCalls.length,0);
    approval=await reviewed();settings.emailsEnabled=false;
    delivery=await (await post('/api/mail/send',{date:mailReq.date,kind:mailReq.kind,approvals:[approval]})).json();
    assert.equal(delivery.skipped.length,1);assert.equal(mailCalls.length,0);
    settings.emailsEnabled=true;approval=await reviewed();
    delivery=await (await post('/api/mail/send',{date:mailReq.date,kind:mailReq.kind,approvals:[approval]})).json();
    assert.equal(delivery.sent.length,1);assert.equal(mailCalls.length,1);assert.equal(mailCalls[0].to,'changed@example.com');assert.equal(report.rows[0].activityMailSent,true);
    assert.equal(report.rows[0].mailEvents[0].messageId,'mock-smtp-message-id');
    delivery=await (await post('/api/mail/send',{date:mailReq.date,kind:mailReq.kind,approvals:[approval]})).json();
    assert.equal(delivery.skipped.length,1);assert.equal(mailCalls.length,1);
    // Approved corrections preserve sent records and withheld rows, with a prior revision.
    const correction=new FormData();correction.append('file',new Blob(['Member,Time,Activity,Date\nAnother Person,8:00:00,45%,2026-12-12\n']),'corrected.csv');
    res=await fetch(base+'/api/upload/preview',{method:'POST',headers,body:correction});assert.equal(res.status,200);const review=await res.json();assert.deepEqual(review.days[0].retained,['Example Person','Ignored Person']);correction.append('token',review.token);correction.append('employeeDecisions',JSON.stringify(['add']));
    res=await fetch(base+'/api/upload',{method:'POST',headers,body:correction});assert.equal(res.status,200);assert.equal((await res.json()).results[0].status,'merged');
    assert.equal(report.rows.length,3);assert.equal(report.rows.find(r=>r.name==='Example Person').activityMailSent,true);assert.equal(revisions.length,1);
    res=await patch('/api/hr/reminder',{date:'2026-12-12',name:'Example Person',kind:'activity',action:'followup',status:'responded',note:'Synthetic response'});
    assert.equal(res.status,200);assert.equal(report.rows.find(r=>r.name==='Example Person').followups.activity.status,'responded');
    const deleteReport=(expectedUpdatedAt)=>fetch(base+'/api/report/2026-12-12',{method:'DELETE',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({expectedUpdatedAt})});
    res=await deleteReport('bad');assert.equal(res.status,400);
    res=await deleteReport('2026-12-01T00:00:00Z');assert.equal(res.status,409);assert.equal(report.archivedAt||null,null);
    res=await deleteReport(report.updatedAt.toISOString());assert.equal(res.status,200);assert.ok(report.archivedAt);assert.equal(report.rows.length,3);
    let dashboard=await (await fetch(base+'/api/dashboard?date=2026-12-12',{headers})).json();
    assert.equal(dashboard.report,null);assert.equal(dashboard.trashed.reportDate,'2026-12-12');assert.equal(dashboard.summary.members,0);assert.ok(dashboard.rows.every(r=>r.hours===null));assert.equal(dashboard.availableDates.length,0);
    const activeRange=await (await fetch(base+'/api/hr/range?from=2026-12-12&to=2026-12-12',{headers})).json();assert.equal(activeRange.days.length,0);
    const trashRange=await (await fetch(base+'/api/hr/range?from=2026-12-12&to=2026-12-12&archived=only',{headers})).json();assert.equal(trashRange.days.length,1);assert.ok(trashRange.days[0].archivedAt);
    assert.equal((await post('/api/mail/preview',mailReq)).status,200);
    assert.equal(mailCalls.length,1);
    res=await post('/api/report/2026-12-12/restore',{});assert.equal(res.status,200);assert.equal(report.archivedAt,null);
    dashboard=await (await fetch(base+'/api/dashboard?date=2026-12-12',{headers})).json();assert.ok(dashboard.report);assert.equal(dashboard.trashed,null);assert.equal(dashboard.summary.members,3);
    // Two saved days with different hours, efficiency and email history.
    const otherDate='2026-12-11',previous=structuredClone(report);
    previous.reportDate=otherDate;previous._id='previousReport';
    previous.rows=previous.rows.filter(r=>r.name==='Example Person').map(r=>({...r,hours:6,activity:55,mailSent:false,activityMailSent:false,hoursMailSent:false,activityMailSentAt:null,mailSentAt:null,mailEvents:[]}));
    otherReports=[previous];
    const {dailyEmails,emailCounts,filterEmails}=require('../src/lib/emailView');
    const jan=await (await fetch(base+'/api/hr/range?from=2026-12-12&to=2026-12-12&detailDate=2026-12-12',{headers})).json();
    assert.deepEqual(jan.days.map(d=>d.reportDate),['2026-12-12']);
    assert.equal(jan.days[0].rows.length,3);const janRow=jan.days[0].rows.find(r=>r.name==='Example Person');
    assert.equal(janRow.hours,7.5);assert.equal(janRow.activityState,'Sent');assert.equal(janRow.lowHours,true);
    const prevDay=await (await fetch(base+'/api/hr/range?from='+otherDate+'&to='+otherDate+'&detailDate='+otherDate,{headers})).json();
    assert.deepEqual(prevDay.days.map(d=>d.reportDate),[otherDate]);assert.equal(prevDay.days[0].rows.length,1);
    assert.equal(prevDay.days[0].rows[0].hours,6);assert.equal(prevDay.days[0].rows[0].activity,55);
    assert.equal(prevDay.days[0].rows[0].activityState,'Not required');assert.equal(prevDay.days[0].rows[0].hoursState,'Ready');
    const previousDash=await (await fetch(base+'/api/dashboard?date='+otherDate,{headers})).json();
    assert.equal(previousDash.selectedDate,otherDate);
    assert.equal(emailCounts(dailyEmails(previousDash,otherDate)).sent,0);
    assert.deepEqual(filterEmails(dailyEmails(previousDash,otherDate),{filter:'ready'}).map(e=>e.id),['hours:Example Person']);
    assert.equal(emailCounts(dailyEmails(dashboard,'2026-12-12')).sent,1); // sending efficiency never marks a short-hours reminder sent
    assert.equal(filterEmails(dailyEmails(dashboard,'2026-12-12'),{filter:'ready'}).some(e=>e.id==='hours:Example Person'),true);
    assert.deepEqual(dailyEmails(previousDash,'2026-12-12'),[]);
    const wrongDay=await (await fetch(base+'/api/hr/range?from=2026-12-10&to=2026-12-10&detailDate=2026-12-10',{headers})).json();assert.deepEqual(wrongDay.days,[]);
    const previousExcel=await fetch(base+'/api/hr/export?from='+otherDate+'&to='+otherDate,{headers});assert.equal(previousExcel.status,200);
    const xlsxPrev=require('xlsx'),wbPrev=xlsxPrev.read(Buffer.from(await previousExcel.arrayBuffer()),{type:'buffer'}),records=xlsxPrev.utils.sheet_to_json(wbPrev.Sheets[wbPrev.SheetNames[0]]);
    assert.equal(records.length,1);assert.equal(records[0].Date,otherDate);assert.equal(records[0]['Worked hours'],6);
    const dateApproval=await (await post('/api/mail/preview',{...mailReq,date:otherDate,kind:'hours'})).json();assert.equal(dateApproval.previews.length,1);
    const mismatch=await (await post('/api/mail/send',{date:mailReq.date,kind:'hours',approvals:[dateApproval.previews[0].approval]})).json();
    assert.equal(mismatch.skipped.length,1);assert.equal(mailCalls.length,1);
    otherReports=[];
    // An approved hours reminder becomes invalid as soon as a tracker refresh
    // changes this employee to absent. Absence is visible in both reports/export.
    const hoursReq={date:mailReq.date,kind:'hours',names:['Example Person']};
    // In production Mongoose populates this field; the in-memory test model does not.
    report.rows.find(r=>r.name==='Example Person').hoursMailSent=false;
    const hoursPreview=await (await post('/api/mail/preview',hoursReq)).json();assert.equal(hoursPreview.previews.length,1);
    const originalReport=structuredClone(report);
    report.source='gatp_tracker';const absentRow=report.rows.find(r=>r.name==='Example Person');
    Object.assign(absentRow,{hours:0,activity:null,absent:true,dataIssues:[]});report.updatedAt=new Date(Date.now()+1000);
    const absentPreview=await (await post('/api/mail/preview',hoursReq)).json();assert.equal(absentPreview.previews.length,0);
    const staleDelivery=await (await post('/api/mail/send',{date:mailReq.date,kind:'hours',approvals:[hoursPreview.previews[0].approval]})).json();assert.equal(staleDelivery.skipped.length,1);assert.equal(mailCalls.length,1);
    const absenceRange=await (await fetch(base+'/api/hr/range?from=2026-12-12&to=2026-12-12&detailDate=2026-12-12&status=absent',{headers})).json();
    assert.equal(absenceRange.days[0].summary.absent,1);assert.equal(absenceRange.days[0].rows[0].absent,true);assert.equal(absenceRange.days[0].rows[0].hours,0);
    const ex=await fetch(base+'/api/hr/export?from=2026-12-12&to=2026-12-12&status=absent',{headers});assert.equal(ex.status,200);
    const xlsx=require('xlsx'),wb=xlsx.read(Buffer.from(await ex.arrayBuffer()),{type:'buffer'}), exported=xlsx.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);assert.equal(exported[0].Status,'Absent');assert.equal(exported[0]['Worked hours'],0);
    Object.assign(report,originalReport);rows=report.rows;
    assert.ok(auditEvents.some(e=>e.action==='report.archive'));
    res=await patch('/api/employees/bulk',{ids:employees.map(e=>e._id),patch:{exclude:true}});assert.equal(res.status,200);
    const bulk=auditEvents.find(e=>e.action==='employee.bulk');assert.equal(bulk.subject,'2 employees');assert.equal(bulk.details.employeeIds.length,2);assert.equal(bulk.details.employees[0].name,'Example Person');
    res=await fetch(base+'/api/hr/audit',{headers});assert.equal(res.status,200);
    const auditData=await res.json();assert.ok(auditData.events.some(e=>e.action==='employee.import'&&e.details.ignored.includes('Ignored Person')));
    assert.equal(employees.some(e=>e.name==='Ignored Person'),false);
    assert.ok(auditEvents.some(e=>e.action==='reminder.followup'));
    // Date-column Daily Report: don't overwrite tracker or richer file data,
    // preserve weekly activity as unavailable and save only the eligible date.
    const lastDate='2026-12-11',futureDate=new Date(Date.now()+86400000*5).toISOString().slice(0,10);
    const daily=new FormData();daily.append('file',new Blob(['Organization,Time Zone,Member,'+lastDate+',2026-12-12,'+futureDate+',Total worked,Activity\nSample,Asia/Kolkata,Example Person,6:30:00,1:00:00,0:00:00,7:30:00,32%\n']),'daily.csv');
    report.source='gatp_tracker';
    const protectedReport=structuredClone(report);
    res=await fetch(base+'/api/upload/preview',{method:'POST',headers,body:daily});assert.equal(res.status,200);
    let dailyPreview=await res.json();assert.deepEqual(dailyPreview.futureDates,[futureDate]);assert.equal(dailyPreview.days.length,1);assert.equal(dailyPreview.days[0].date,lastDate);assert.equal(dailyPreview.blockedDates[0].date,'2026-12-12');assert.match(dailyPreview.blockedDates[0].reason,/GATP Time Tracker/);assert.deepEqual(report,protectedReport);
    report.source='file';
    res=await fetch(base+'/api/upload/preview',{method:'POST',headers,body:daily});assert.equal(res.status,200);dailyPreview=await res.json();assert.match(dailyPreview.blockedDates[0].reason,/already contains daily activity/);
    assert.equal(dailyPreview.days[0].rows[0].activityUnavailable,true);assert.equal(dailyPreview.days[0].rows[0].hours,6.5);
    daily.append('token',dailyPreview.token);
    daily.append('employeeDecisions','[]');
    res=await fetch(base+'/api/upload',{method:'POST',headers,body:daily});assert.equal(res.status,200);
    const dailySave=await res.json();assert.deepEqual(dailySave.savedDates,[lastDate]);assert.equal(dailySave.blockedDates.length,1);assert.equal(report.source,'hubstaff_daily');assert.equal(report.rows[0].activity,null);assert.equal(report.rows[0].activityUnavailable,true);assert.equal(report.rows[0].hours,6.5);
    employees[0].exclude=false;
    res=await post('/api/mail/preview',{date:lastDate,kind:'activity',names:['Example Person']});assert.equal((await res.json()).previews.length,0);
    res=await post('/api/mail/preview',{date:lastDate,kind:'hours',names:['Example Person']});assert.equal((await res.json()).previews.length,1);
    assert.equal(mailCalls.length,1);
    // A one-day export with the same date-column layout must enrich the
    // already saved hours-only record and enable a valid efficiency preview.
    report.rows[0].hoursMailSent=true;
    const single=new FormData();single.append('file',new Blob(['"Organization","Time Zone","Member","'+lastDate+'","Total worked","Activity"\n"Sample","Asia/Kolkata","Example Person","6:30:00","6:30:00","32%"\n']),'single.csv');
    const oneDay=await (await fetch(base+'/api/upload/preview',{method:'POST',headers,body:single})).json();assert.equal(oneDay.activityScope,'daily');assert.equal(oneDay.days[0].rows[0].activity,32);assert.equal(oneDay.days[0].rows[0].activityUnavailable,false);
    single.append('token',oneDay.token);single.append('employeeDecisions','[]');
    const oneDayCommit=await (await fetch(base+'/api/upload',{method:'POST',headers,body:single})).json();assert.deepEqual(oneDayCommit.savedDates,[lastDate]);assert.equal(report.rows[0].hoursMailSent,true);
    const enriched=await (await fetch(base+'/api/hr/range?from='+lastDate+'&to='+lastDate+'&detailDate='+lastDate,{headers})).json();
    assert.equal(enriched.days[0].rows[0].activity,32);assert.equal(enriched.days[0].rows[0].activityState,'Ready');assert.equal(enriched.days[0].rows[0].hoursState,'Sent');
    res=await post('/api/mail/preview',{date:lastDate,kind:'activity',names:['Example Person']});assert.equal((await res.json()).previews.length,1);
    res=await post('/api/mail/preview',{date:lastDate,kind:'hours',names:['Example Person']});assert.equal((await res.json()).previews.length,0);
    assert.equal(mailCalls.length,1);
    const tooBig=new FormData();tooBig.append('file',new Blob([Buffer.alloc(4*1024*1024+1)]),'large.csv');
    assert.equal((await fetch(base+'/api/upload',{method:'POST',headers,body:tooBig})).status,413);
    res=await fetch(base+'/api/auth/logout',{method:'POST',headers});assert.equal(res.status,200);assert.match(res.headers.get('set-cookie'),/Max-Age=0/);
  } finally {await new Promise(r=>server.close(r));}
});
