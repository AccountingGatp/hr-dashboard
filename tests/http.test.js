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
  let rows=[], employees=[], report=null;
  stub('../src/models/Employee',{
    init:async()=>{}, countDocuments:async()=>employees.length,
    find:()=>({select:()=>({lean:async()=>employees}),sort:()=>({lean:async()=>employees})}),
    insertMany:async(items)=>{employees.push(...items.map((e,i)=>({...e,_id:'e'+i})));},
  });
  stub('../src/models/Report',{
    init:async()=>{},create:async(r)=>{report={...r,_id:'testReport',updatedAt:new Date()};rows=report.rows;return report;},
    findOne:()=>({lean:async()=>report,sort:()=>({lean:async()=>report})}),
    find:()=>({select:()=>({sort:()=>({lean:async()=>report?[{reportDate:report.reportDate}]:[]})})}),
  });
  const Setting=require('../src/models/Setting');
  Setting.init=async()=>{};
  Setting.load=async()=>({activityThreshold:40,hoursThreshold:8.5,ccEmails:'',templates:Setting.DEFAULT_TEMPLATES});
  const app=require('../server');
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const base='http://127.0.0.1:'+server.address().port;
  try {
    let res=await fetch(base+'/');assert.equal(res.status,200);assert.match(await res.text(),/Daily Efficiency Review/);
    res=await fetch(base+'/app.js');assert.equal(res.status,200);
    res=await fetch(base+'/api/status');assert.equal(res.status,200);const status=await res.json();assert.equal(status.user,null);assert.equal(status.smtp.user,'');assert.equal(status.mailFrom,'');assert.match(res.headers.get('cache-control'),/no-store/);
    assert.equal((await fetch(base+'/api/dashboard')).status,401);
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
    const form=new FormData();form.append('file',new Blob(['Member,Time,Activity,Date\nExample Person,7:30:00,37%,2026-12-12\n']),'hubstaff.csv');
    res=await fetch(base+'/api/upload',{method:'POST',headers,body:form});assert.equal(res.status,200);const result=await res.json();assert.equal(result.report.reportDate,'2026-12-12');assert.equal(rows[0].hours,7.5);assert.equal(employees.length,1);
    const tooBig=new FormData();tooBig.append('file',new Blob([Buffer.alloc(4*1024*1024+1)]),'large.csv');
    assert.equal((await fetch(base+'/api/upload',{method:'POST',headers,body:tooBig})).status,413);
    res=await fetch(base+'/api/auth/logout',{method:'POST',headers});assert.equal(res.status,200);assert.match(res.headers.get('set-cookie'),/Max-Age=0/);
  } finally {await new Promise(r=>server.close(r));}
});
