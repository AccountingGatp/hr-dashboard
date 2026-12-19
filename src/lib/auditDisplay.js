// Presentation only: keep the original audit fields unchanged and translate
// old comma-separated IDs using the current roster when a snapshot is absent.
const labels={
  'employee.create':'Employee added','employee.update':'Employee updated','employee.bulk':'Bulk employee update',
  'employee.deactivate':'Employee deactivated','employee.import':'New employee review',
  'report.import':'Report imported','report.archive':'HR report moved to Trash','report.restore':'HR report restored','report.finalize':'Report status updated',
  'leave.save':'Leave recorded','leave.remove':'Leave removed','holiday.save':'Holiday added','holiday.remove':'Holiday removed',
  'settings.update':'Settings updated','template.update':'Email template updated','reminder.skip':'Reminder skipped',
  'reminder.unskip':'Reminder reopened','reminder.followup':'Follow-up recorded','reminder.verify':'Delivery verified',
};
const idPattern=/^[a-f0-9]{24}$/i;
const fieldLabels={exclude:'Employee emails',excludeActivity:'Efficiency emails',excludeHours:'Short-hours emails',status:'Employment status',
  department:'Department',manager:'Manager',teamLead:'Team leader',pauseUntil:'Reminders paused until',activityThreshold:'Activity standard',hoursThreshold:'Working hours standard',
  emailsEnabled:'All emails',activityEmailsEnabled:'Efficiency emails',hoursEmailsEnabled:'Short-hours emails',ccEmails:'CC recipients',workdays:'Working days',
  name:'Name',email:'Email address',lookupName:'Name matching key',aliases:'Name aliases',externalId:'Tracking ID',joiningDate:'Joining date',leavingDate:'Leaving date',note:'Note'};
const humanize=s=>String(s||'').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[._]/g,' ').replace(/^./,c=>c.toUpperCase());
const labelOf=k=>fieldLabels[k]||humanize(k);
function fieldValue(k,v){
  if(v==null||v==='')return 'Not set';
  if(typeof v==='boolean')return k.startsWith('exclude')?(v?'Off':'On'):(v?'On':'Off');
  if(Array.isArray(v))return v.length?v.join(', '):'None';
  if(typeof v==='object')return JSON.stringify(v);
  if(k==='status')return humanize(v);
  return String(v);
}
function describeAudit(event,byId=new Map()){
  const d=event.details||{},action=String(event.action||''),raw=String(event.subject||'');
  const patch=d.patch||d.after||{};
  const changes=Object.entries(patch).filter(([k])=>!['lookupName','aliases'].includes(k)).map(([k,v])=>({label:labelOf(k),value:fieldValue(k,v),...(d.before&&Object.prototype.hasOwnProperty.call(d.before,k)?{before:fieldValue(k,d.before[k])}:{})}));
  const changeText=changes.slice(0,3).map(c=>c.label+': '+c.value).join(' · ')+(changes.length>3?' · +'+(changes.length-3)+' more':'');
  let subject=raw||'—',summary=changeText,people=[],unresolved=0;
  if(action==='employee.bulk'){
    const oldIds=raw.split(',').map(x=>x.trim()).filter(id=>idPattern.test(id));
    const ids=[...new Set(Array.isArray(d.employeeIds)?d.employeeIds.map(String):oldIds)];
    const snapshots=new Map((Array.isArray(d.employees)?d.employees:[]).map(e=>[String(e.id),e.name]));
    people=ids.map(id=>snapshots.get(id)||byId.get(id)).filter(Boolean);
    unresolved=ids.length-people.length;
    subject=ids.length?ids.length+' employee'+(ids.length===1?'':'s'):raw||'Employees';
    summary=[Number.isFinite(d.count)?d.count+' updated':'',changeText].filter(Boolean).join(' · ');
  }else if(action==='employee.import'){
    const added=Array.isArray(d.added)?d.added:[],ignored=Array.isArray(d.ignored)?d.ignored:[];
    subject=(added.length+ignored.length)+' employee'+(added.length+ignored.length===1?'':'s');
    summary=added.length+' added for verification · '+ignored.length+' not added';
    people=[...added,...ignored];
  }else if(action.startsWith('employee.')||action.startsWith('leave.')){
    subject=d.name||byId.get(raw)||(idPattern.test(raw)?'Employee record':subject);
    if(action.startsWith('leave.'))summary=[d.date,action==='leave.save'?(d.fraction===.5?'Half day':'Full day'):'',d.note].filter(Boolean).join(' · ');
  }else if(action==='report.import'){
    summary=[d.replaced?'Corrected report':'New report',Number.isFinite(d.rows)?d.rows+' tracking rows':'',d.filename].filter(Boolean).join(' · ');
  }else if(action==='report.finalize')summary=d.finalized?'Finalized':'Draft';
  else if(action==='template.update')subject=raw==='activity'?'Efficiency reminder':raw==='hours'?'Short-hours reminder':subject;
  else if(action==='settings.update')subject='Global settings';
  else if(action.startsWith('reminder.'))summary=[d.status?humanize(d.status):'',d.note].filter(Boolean).join(' · ');
  else if(action.startsWith('holiday.'))summary=d.note||'';
  return {actionLabel:labels[action]||humanize(action)||'Audit event',subject,summary,people,unresolved,changes};
}
module.exports={describeAudit,fieldValue};
