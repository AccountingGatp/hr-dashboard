// Read-only presentation model. Sending is still authorized by /api/mail/preview
// and /api/mail/send for one explicit work date and reminder type.
const KINDS=['activity','hours'];
const HELD=new Set(['Paused','Review data','Refresh required','Missing email','Verification required','Activity unavailable']);
function dailyEmails(dash,date) {
  if(!dash?.report||dash.selectedDate!==date||dash.report.reportDate!==date||dash.report.archivedAt)return [];
  return (dash.rows||[]).flatMap(row=>KINDS.map(kind=>{
    let state=row[kind+'State']||'Not required';
    if(state==='Not required'&&row.missing&&!row.exception)state='Review data';
    const category=state==='Ready'?'ready':state==='Sent'?'sent':state==='Failed'?'failed':state==='Skipped'?'skipped':HELD.has(state)?'held':'not-required';
    const pending=!!row[kind==='activity'?'pendingActivity':'pendingHours'];
    const reason=state==='Review data'&&row.missing?'Missing tracking data':state==='Activity unavailable'?'Daily efficiency is not available':state==='Paused'?(row.hold||(row[kind==='activity'?'excludeActivity':'excludeHours']?'Individual reminder type disabled':dash.thresholds?.[kind+'EmailsEnabled']===false?'Reminder type disabled':'Email paused')):state==='Not required'?(row.exception||(row.absent?'Absent — no reminders':'No reminder required')):'';
    return {id:kind+':'+row.name,kind,state,category,canReview:pending&&(category==='ready'||category==='failed'),reason,row};
  }));
}
function emailCounts(entries) {
  const counts={all:0,ready:0,sent:0,held:0,failed:0,skipped:0,'not-required':0};
  for(const e of entries){counts[e.category]++;if(e.category!=='not-required')counts.all++;}
  return counts;
}
function filterEmails(entries,{kind='all',filter='all',search=''}={}) {
  const q=search.trim().toLowerCase();
  return entries.filter(e=>(kind==='all'||e.kind===kind)&&(filter==='all'?e.category!=='not-required':e.category===filter)&&(!q||[e.row.name,e.row.displayName,e.row.email,e.row.department].some(v=>String(v||'').toLowerCase().includes(q))));
}
module.exports={dailyEmails,emailCounts,filterEmails};
