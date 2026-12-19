const crypto=require('crypto');
const Report=require('../models/Report');
const {sendEmail}=require('./mailer');
async function deliverOne(report,target,cc,resend=false,expectedSentAt,actor='system') {
  const {name,kind,email,subject,text,html}=target,field=kind+'Mail';
  const token=crypto.randomUUID();
  const row={name,absent:{$ne:true},[field+'Claim']:{$in:[null,'']},[field+'Sent']:{$ne:true}};
  // Sent mail can never be re-sent through the normal reminder queue.
  row.$or=[{mailSent:{$ne:true}},{[field+'Sent']:{$exists:true}}];
  row['skips.'+kind]={$exists:false};
  const filter={_id:report.id,uploadedAt:report.uploadedAt,...(report.updatedAt?{updatedAt:report.updatedAt}:{}),archivedAt:null,finalized:{$ne:false},rows:{$elemMatch:row}};
  const claimed=await Report.updateOne(filter,{$set:{['rows.$.'+field+'Claim']:token}});
  if(!claimed.matchedCount)return {status:'skipped',error:'Already sent, modified, or being processed. Refresh and review.'};
  const claimFilter={_id:report.id,rows:{$elemMatch:{name,[field+'Claim']:token}}};
  const event={id:token,kind,to:email,cc:cc||'',subject,text,actor,at:new Date()};
  let messageId;
  try {messageId=await sendEmail({to:email,cc,subject,text,html});}
  catch(err){
    const known=Number(err.responseCode)>=400||['EAUTH','EENVELOPE','EDNS','ECONNREFUSED'].includes(err.code);
    const error=known?'SMTP rejected delivery. Check email settings and retry.':'Delivery uncertain. Verify with the sent mailbox before retrying.';
    await Report.updateOne(claimFilter,{$set:{['rows.$.'+field+'Error']:error,...(known?{['rows.$.'+field+'Claim']:''}:{})},
      $push:{'rows.$.mailEvents':{...event,status:known?'failed':'uncertain',error}}});
    return {status:'failed',error};
  }
  const now=new Date();
  const result=await Report.updateOne(claimFilter,{$set:{
    ['rows.$.'+field+'Sent']:true,['rows.$.'+field+'SentAt']:now,['rows.$.'+field+'Error']:'',['rows.$.'+field+'Claim']:'',
    'rows.$.mailSent':true,'rows.$.mailSentAt':now,'rows.$.mailError':'',
  },$push:{'rows.$.mailEvents':{...event,at:now,status:'sent',messageId:typeof messageId==='string'?messageId:messageId?.messageId||'',accepted:messageId?.accepted||[],rejected:messageId?.rejected||[]}}});
  if(!result.matchedCount)return {status:'failed',error:'Delivery accepted, but could not verify stored status. Contact IT before retrying.'};
  return {status:'sent'};
}
module.exports={deliverOne};
