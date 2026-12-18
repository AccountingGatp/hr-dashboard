const crypto=require('node:crypto');
const stable=(value)=>JSON.stringify(value,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.keys(v).sort().reduce((o,k)=>(o[k]=v[k],o),{}):v);
const digest=value=>crypto.createHash('sha256').update(Buffer.isBuffer(value)?value:stable(value)).digest('hex');
function issue(scope,payload,ttl=20*60*1000){
  const body=Buffer.from(JSON.stringify({scope,payload,exp:Date.now()+ttl})).toString('base64url');
  const sig=crypto.createHmac('sha256',process.env.SESSION_SECRET).update(body).digest('base64url');
  return body+'.'+sig;
}
function read(scope,token) {
  try{
    const [body,sig,...rest]=String(token||'').split('.');
    if(rest.length||!body||!sig)return null;
    const expected=crypto.createHmac('sha256',process.env.SESSION_SECRET).update(body).digest('base64url');
    if(sig.length!==expected.length||!crypto.timingSafeEqual(Buffer.from(sig),Buffer.from(expected)))return null;
    const data=JSON.parse(Buffer.from(body,'base64url').toString());
    return data.scope===scope&&data.exp>Date.now()?data.payload:null;
  }catch{return null;}
}
module.exports={digest,issue,read};
