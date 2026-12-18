const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const XLSX = require('xlsx');
const {parseDays, guessReportDate} = require('../src/lib/parse');

test('CSV, XLSX, XLS buffers parse correctly without writing files', () => {
  const data = [['Member','Time','Activity','Date'],['Example Person','7:30:00','37%','2026-12-12'],['Example Person','8:45:00','45%','2026-12-13']];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook,XLSX.utils.aoa_to_sheet(data),'Report');
  for (const bookType of ['csv','xlsx','xls']) {
    const buffer = XLSX.write(workbook,{bookType,type:'buffer'});
    const parsed = parseDays(buffer);
    assert.equal(parsed.days.length,2);
    assert.equal(parsed.days[0].rows[0].hours,7.5);
    assert.equal(parsed.days[0].rows[0].activity,37);
    assert.equal(parsed.days[1].reportDate,'2026-12-13');
  }
  assert.equal(guessReportDate('Hubstaff-2026-12-12.xlsx'),'2026-12-12');
  assert.throws(() => parseDays(Buffer.from('Not a Hubstaff report')));
});

test('Vercel session survives module reload and rejects malformed/tampered cookies', () => {
  process.env.ADMIN_USER='test-hr';
  process.env.ADMIN_PASS='TestPass9';
  process.env.SESSION_SECRET='mock-session-secret-only-for-offline-tests-12345678';
  process.env.VERCEL='1';
  const mod = require.resolve('../src/lib/auth');
  const first = require(mod);
  assert.equal(first.authConfigError(), null);
  assert.equal(first.validPassword('abc'), true);
  assert.equal(first.validPassword(''), false);
  assert.equal(first.validPassword('   '), false);
  assert.equal(first.validPassword('a'.repeat(1025)), false);
  process.env.ADMIN_PASS='';
  assert.ok(first.authConfigError());
  process.env.ADMIN_PASS='TestPass9';
  let cookie;
  first.setSession({setHeader(k,v){cookie=v;}},'test-hr');
  assert.match(cookie,/HttpOnly/);
  assert.match(cookie,/SameSite=Lax/);
  assert.match(cookie,/; Secure/);
  delete require.cache[mod];
  const second = require(mod);
  const raw = cookie.split(';')[0];
  assert.equal(second.currentUser({headers:{cookie:raw}}),'test-hr');
  assert.equal(second.currentUser({headers:{cookie:raw+'x'}}),null);
  assert.equal(second.currentUser({headers:{cookie:'defr_session=%wrong'}}),null);
  process.env.SESSION_SECRET='';
  assert.ok(second.authConfigError());
  assert.equal(second.currentUser({headers:{cookie:raw}}),null);
  delete process.env.VERCEL;
});

function stub(rel, value) {
  const id = require.resolve(rel);
  require.cache[id] = {id,filename:id,loaded:true,exports:value};
}
test('Mail claims prevent concurrent duplicates and retain uncertain delivery state', async () => {
  let calls = 0;
  let row = {name:'Example',activityMailClaim:'',activityMailSent:false};
  let smtpError;
  stub('../src/models/Report',{updateOne:async (filter,op)=>{
    const query = filter.rows.$elemMatch;
    for (const [key,value] of Object.entries(query)) {
      if(key==='$or') continue;
      if(value && '$exists' in Object(value)) { if ((row[key]!==undefined)!==value.$exists) return {matchedCount:0};continue; }
      if(value && '$in' in Object(value)) { if (!value.$in.includes(row[key])) return {matchedCount:0}; }
      else if(value && '$ne' in Object(value)) { if(row[key]===value.$ne) return {matchedCount:0}; }
      else if(row[key]!==value) return {matchedCount:0};
    }
    for(const [key,value] of Object.entries(op.$set)) row[key.replace('rows.$.','')]=value;
    return {matchedCount:1};
  }});
  stub('../src/lib/mailer',{sendEmail:async()=>{calls++; await new Promise(r=>setTimeout(r,15)); if(smtpError) throw smtpError;}});
  delete require.cache[require.resolve('../src/lib/mailDelivery')];
  const {deliverOne} = require('../src/lib/mailDelivery');
  const report={id:'report1',uploadedAt:new Date()};
  const target={name:'Example',kind:'activity',email:'person@example.com',sent:false};
  const outcomes=await Promise.all([deliverOne(report,target,'',false),deliverOne(report,target,'',false)]);
  assert.deepEqual(outcomes.map(r=>r.status).sort(),['sent','skipped']);
  assert.equal(calls,1);
  assert.equal(row.activityMailSent,true);
  assert.equal((await deliverOne(report,target,'',false)).status,'skipped');
  row={name:'Example',activityMailClaim:'',activityMailSent:false};
  smtpError=Object.assign(new Error('socket closed'),{code:'ETIMEDOUT'});
  assert.equal((await deliverOne(report,target,'',false)).status,'failed');
  assert.notEqual(row.activityMailClaim,'');
  assert.equal((await deliverOne(report,target,'',false)).status,'skipped');
  row={name:'Example',activityMailClaim:'',activityMailSent:false};
  smtpError=Object.assign(new Error('rejected'),{responseCode:550});
  assert.equal((await deliverOne(report,target,'',false)).status,'failed');
  assert.equal(row.activityMailClaim,'');
});

test('Corrected report retains mail history and refuses concurrent delivery replacement', async () => {
  const old={_id:'id',updatedAt:new Date(),rows:[{name:'Example',activityMailSent:true,activityMailSentAt:new Date()}]};
  let saved;
  stub('../src/models/Report',{findOne:()=>({lean:async()=>old}),updateOne:async(f,u)=>{saved=u.$set;return {matchedCount:1};}});
  delete require.cache[require.resolve('../src/lib/saveReport')];
  const {saveReport}=require('../src/lib/saveReport');
  assert.equal(await saveReport('2026-12-12','corrected.csv',[{name:'Example',hours:8,activity:40}]),true);
  assert.equal(saved.rows[0].activityMailSent,true);
  assert.equal(saved.rows[0].hours,8);
  await assert.rejects(()=>saveReport('2026-12-12','partial.csv',[{name:'New',hours:8}]),/omits a person/);
  old.rows[0].activityMailClaim='in-progress';
  await assert.rejects(()=>saveReport('2026-12-12','corrected.csv',[{name:'Example',hours:8}]),/in progress/);
});
