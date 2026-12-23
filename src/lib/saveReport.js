const Report=require('../models/Report');
const ReportRevision=require('../models/ReportRevision');
const {key}=require('./policy');
const conflict=message=>Object.assign(new Error(message),{status:409});
const noClaims={$not:{$elemMatch:{$or:[
  {activityMailClaim:{$exists:true,$nin:['',null]}},{hoursMailClaim:{$exists:true,$nin:['',null]}}
]}}};
const version=rep=>{if(!rep)return null;const at=rep.updatedAt||rep.uploadedAt;return at?new Date(at).toISOString():String(rep._id);};
const rowKey=r=>r.employeeId?'id:'+r.employeeId:'name:'+key(r.name);
async function saveReport(reportDate,sourceFile,newRows,options={}) {
  const previous=await Report.findOne({reportDate}).lean();
  if(options.expectedVersion!==undefined&&version(previous)!==options.expectedVersion)throw conflict('Report changed since preview. Review it again.');
  if(previous?.archivedAt&&!options.restoreArchived)throw conflict('Restore this report from Trash before updating it.');
  if(previous?.rows.some(r=>r.activityMailClaim||r.hoursMailClaim))throw conflict('A mail is in progress or requires verification for '+reportDate+'. Previously saved dates were retained.');
  const oldById=new Map();
  for(const r of previous?.rows||[]){
    const id=r.employeeId||options.resolveEmployee?.(r);
    const k=id?'id:'+id:rowKey(r);
    if(oldById.has(k))throw conflict('Existing report has ambiguous duplicate employee rows. Contact HR before correcting it.');
    oldById.set(k,r);
  }
  const oldByName=new Map((previous?.rows||[]).map(r=>[key(r.name),r]));
  const matched=new Set();
  const rows=newRows.map(r=>{
    const old=oldById.get(rowKey(r))||oldByName.get(key(r.name));
    if(old)matched.add(old);
    const row={name:r.name,sourceName:r.sourceName||r.name,timeText:r.timeText,hours:r.hours,activity:r.activity,activityUnavailable:r.activityUnavailable===true,absent:r.absent===true,employeeId:r.employeeId||old?.employeeId||'',dataIssues:r.dataIssues||[],policy:old?.policy||r.policy};
    if(old)for(const k of ['mailSent','mailSentAt','mailError','activityMailSent','activityMailSentAt','activityMailError','hoursMailSent','hoursMailSentAt','hoursMailError','mailEvents','followups','skips'])if(old[k]!==undefined)row[k]=old[k];
    if(old?.mailSent&&old.activityMailSent===undefined)row.activityMailSent=true;
    if(old?.mailSent&&old.hoursMailSent===undefined)row.hoursMailSent=true;
    return row;
  });
  const omitted=(previous?.rows||[]).filter(r=>!matched.has(r));
  if(options.merge)rows.push(...omitted);
  else if(omitted.some(r=>r.mailSent||r.activityMailSent||r.hoursMailSent||r.mailEvents?.length))throw conflict('The replacement for '+reportDate+' omits a person already emailed. Upload the complete corrected report to preserve delivery history.');
  const changes={reportDate,sourceFile,rows,uploadedAt:new Date(),source:options.source||'file',finalized:options.finalized!==false,trackerFetchedAt:options.trackerFetchedAt?new Date(options.trackerFetchedAt):null,...(previous?.archivedAt&&options.restoreArchived?{archivedAt:null}:{})};
  if(previous){
    if(options.protectHistory) {
      // Snapshot before the compare-and-swap; a racing mutation can only cause a
      // harmless extra backup, never a silently lost row.
      await ReportRevision.updateOne({reportDate,version:version(previous)},{$setOnInsert:{reportDate,version:version(previous),report:previous,actor:options.actor||'system'}},{upsert:true});
    }
    const result=await Report.updateOne({_id:previous._id,updatedAt:previous.updatedAt||null,rows:noClaims},{$set:changes});
    if(!result.matchedCount)throw conflict('Report changed while uploading. Refresh and retry.');
    return true;
  }
  await Report.create(changes);
  return false;
}
module.exports={saveReport,noClaims,version,rowKey};
