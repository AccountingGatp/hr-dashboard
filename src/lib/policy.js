const key = name=>String(name||'').trim().replace(/\s+/g,' ').toLowerCase();
const dateKey = (d=new Date())=>new Intl.DateTimeFormat('en-CA',{timeZone:process.env.REPORT_TIMEZONE||'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(d);
function validDate(value) {
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d=new Date(value+'T00:00:00Z');
  return !Number.isNaN(+d)&&d.toISOString().slice(0,10)===value;
}
const isEmail = value=>/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(String(value||'').trim());
const validMeasure=(v,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=max;
function employeeLookup(employees) {
  const byId=new Map(), byName=new Map(), byExternal=new Map();
  function add(map,k,e){if(!k)return; if(map.has(k)&&map.get(k)!==e)map.set(k,null); else if(!map.has(k))map.set(k,e);}
  for(const e of employees){if(e._id!=null)byId.set(String(e._id),e);add(byExternal,e.externalId,e);for(const n of [e.name,e.lookupName,...(e.aliases||[])])add(byName,key(n),e);}
  return {find:r=>r.employeeId?byId.get(String(r.employeeId))||null:r.externalId?byExternal.get(r.externalId)||null:byName.get(key(r.name))||null,byName,byId,byExternal};
}
function dayPolicy(emp,settings,date) {
  const status=emp?(emp.status||'active'):'unmatched';
  const leave=emp?.leaves?.find(l=>l.date===date);
  const holiday=settings.holidays?.find(h=>h.date===date);
  const weekday=validDate(date)?new Date(date+'T00:00:00Z').getUTCDay():-1;
  const working=(settings.workdays||[0,1,2,3,4,5,6]).includes(weekday);
  let exception='';
  if(!emp) exception='Unmatched employee';
  else if(status==='pending') exception='Pending verification';
  // For an inactive employee with a leaving date, retain historical attendance
  // before the date of departure; current inactive status always blocks sending.
  else if(status==='inactive'&&(!emp.leavingDate||date>=emp.leavingDate)) exception='Inactive employee';
  else if(emp.joiningDate&&date<emp.joiningDate) exception='Before joining date';
  else if(emp.leavingDate&&date>=emp.leavingDate) exception='After leaving date';
  else if(holiday) exception='Holiday';
  else if(!working) exception='Non-working day';
  else if(leave?.fraction===1) exception='Full-day leave';
  const fraction=leave?.fraction===0.5?0.5:0;
  return {activityThreshold:emp?.activityThreshold??settings.activityThreshold??40,
    hoursThreshold:Math.round((emp?.hoursThreshold??settings.hoursThreshold??8.5)*(1-fraction)*10000)/10000,
    exception, leaveFraction:leave?.fraction||0,
    department:emp?.department||'',manager:emp?.manager||'',teamLead:emp?.teamLead||'', employeeStatus:status};
}
// A saved tracker snapshot is not a final day's record if it was fetched
// before midnight IST. Passing midnight cannot turn provisional totals into
// confirmed totals: the HR operator must fetch and explicitly replace them.
function trackerRefreshRequired(report={},date,today=dateKey()) {
  if(report?.source!=='gatp_tracker'||!validDate(date)||date>=today||report.archivedAt)return false;
  const fetched=report.trackerFetchedAt||report.uploadedAt;
  const at=fetched?new Date(fetched):null;
  return !at||Number.isNaN(+at)||dateKey(at)<=date;
}
function evaluateRow(raw,emp,settings,date,report={},today=dateKey()) {
  const current=dayPolicy(emp,settings,date);
  const stored=raw.policy;
  const calendarExceptions=['Holiday','Non-working day','Full-day leave','Before joining date','After leaving date'];
  const policy=stored&&!['Pending verification','Unmatched employee'].includes(stored.exception)?{...stored,
    // Approved calendar corrections apply to the day; retain the historical base thresholds.
    exception:calendarExceptions.includes(current.exception)?current.exception:calendarExceptions.includes(stored.exception)?'':stored.exception,
    hoursThreshold:stored.hoursThreshold/(1-(stored.leaveFraction===0.5?0.5:0))*(1-(current.leaveFraction===0.5?0.5:0)),
    leaveFraction:current.leaveFraction}:current;
  const issues=[...(raw.dataIssues||[])];
  const missing=raw.missing===true;
  const activityUnavailable=raw.activityUnavailable===true&&raw.activity===null;
  const noTime=raw.absent===true&&raw.hours===0&&!issues.length;
  const absent=noTime&&!policy.exception;
  if(!missing&&!validMeasure(raw.hours,24))issues.push('Invalid working hours');
  if(!missing&&!noTime&&!activityUnavailable&&!validMeasure(raw.activity,100))issues.push('Missing or invalid activity');
  const refreshRequired=trackerRefreshRequired(report,date,today);
  const blockedData=missing||noTime||issues.length>0||refreshRequired;
  const lowActivity=!policy.exception&&!blockedData&&!activityUnavailable&&raw.activity<policy.activityThreshold;
  const lowHours=!policy.exception&&!blockedData&&raw.hours<policy.hoursThreshold;
  const flagged=Boolean(lowActivity||lowHours);
  let hold='';
  if(!emp)hold='Unmatched employee';
  else if((emp.status||'active')!=='active')hold=emp.status==='pending'?'Pending verification':'Inactive employee';
  else if(report?.archivedAt)hold='Archived report';
  else if(noTime)hold='No tracked time — no reminders';
  else if(report?.finalized===false||!validDate(date))hold='Report not saved';
  else if(date>=today)hold='Workday still in progress';
  else if(current.exception)hold=current.exception;
  else if(refreshRequired)hold='Saved before the workday ended — fetch latest tracker data';
  else if(blockedData)hold=missing?'Missing tracking data':'Data requires review';
  else if(settings.emailsEnabled===false)hold='All emails paused';
  else if(emp.exclude)hold='Employee emails disabled';
  // Pausing is based on actual send date, not an old report date.
  else if(emp.pauseUntil&&emp.pauseUntil>=today)hold='Employee emails temporarily paused';
  const activityOff=Boolean(hold||emp?.excludeActivity||settings.activityEmailsEnabled===false||raw.skips?.activity);
  const hoursOff=Boolean(hold||emp?.excludeHours||settings.hoursEmailsEnabled===false||raw.skips?.hours);
  const activityMailSent=Boolean(raw.activityMailSent||(raw.mailSent&&raw.activityMailSent===undefined));
  const hoursMailSent=Boolean(raw.hoursMailSent||(raw.mailSent&&raw.hoursMailSent===undefined));
  const email=emp?.email||'';
  const goodEmail=isEmail(email);
  const needsActivityMail=lowActivity&&!activityOff;
  const needsHoursMail=lowHours&&!hoursOff;
  const sendableActivity=needsActivityMail&&goodEmail&&!raw.activityMailClaim;
  const sendableHours=needsHoursMail&&goodEmail&&!raw.hoursMailClaim;
  const pendingActivity=sendableActivity&&!activityMailSent;
  const pendingHours=sendableHours&&!hoursMailSent;
  function mailState(kind,low,off,sent,claim,error){
    if(claim)return 'Verification required';
    if(sent)return 'Sent';
    if(raw.skips?.[kind])return 'Skipped';
    if(!noTime&&!policy.exception&&!current.exception&&!missing){
      if(refreshRequired)return 'Refresh required';
      if(issues.length)return 'Review data';
    }
    if(kind==='activity'&&activityUnavailable&&!noTime&&!policy.exception)return 'Activity unavailable';
    if(!low)return 'Not required';
    if(off)return 'Paused';
    if(!goodEmail)return 'Missing email';
    if(error)return 'Failed';
    return 'Ready';
  }
  return {...raw,displayName:emp?.name||raw.name,employeeId:emp?String(emp._id):raw.employeeId||null,
    known:!!emp,email,policy,legacyPolicy:!raw.policy,employeeStatus:emp?(emp.status||'active'):'unmatched',
    department:policy.department||'',manager:policy.manager||'',teamLead:policy.teamLead||'',
    exclude:!!emp?.exclude,excludeActivity:!!emp?.excludeActivity,excludeHours:!!emp?.excludeHours,
    missing,absent,activityUnavailable,refreshRequired,dataIssues:[...new Set(issues)],hold,exception:policy.exception,
    lowActivity:!!lowActivity,lowHours:!!lowHours,flagged,flagReason:lowActivity&&lowHours?'both':lowActivity?'activity':lowHours?'hours':null,
    suppressed:flagged&&!needsActivityMail&&!needsHoursMail,skippedActivity:lowActivity&&activityOff,skippedHours:lowHours&&hoursOff,
    reason:needsActivityMail&&needsHoursMail?'both':needsActivityMail?'activity':needsHoursMail?'hours':null,
    needsActivityMail,needsHoursMail,sendableActivity,sendableHours,pendingActivity,pendingHours,activityMailSent,hoursMailSent,
    activityMailError:raw.activityMailClaim?'Delivery requires verification':raw.activityMailError||'',
    hoursMailError:raw.hoursMailClaim?'Delivery requires verification':raw.hoursMailError||'',
    activityState:mailState('activity',lowActivity,activityOff,activityMailSent,raw.activityMailClaim,raw.activityMailError),
    hoursState:mailState('hours',lowHours,hoursOff,hoursMailSent,raw.hoursMailClaim,raw.hoursMailError),
    sendable:pendingActivity||pendingHours,missingEmail:(needsActivityMail||needsHoursMail)&&!goodEmail,
    mailSent:activityMailSent||hoursMailSent||!!raw.mailSent,
    activityThreshold:policy.activityThreshold,hoursThreshold:policy.hoursThreshold};
}
module.exports={key,dateKey,validDate,isEmail,validMeasure,employeeLookup,dayPolicy,evaluateRow,trackerRefreshRequired};
