const AuditEvent=require('../models/AuditEvent');
async function audit(actor,action,subject,details={}) {
  // Operational events complement authoritative report/mail records. Never report a
  // successfully saved change as failed just because the secondary audit write failed.
  try { await AuditEvent.create({actor:actor||'system',action,subject:String(subject||''),details}); }
  catch(err) { console.error('[audit] event write failed:',action,err.name); }
}
module.exports={audit};
