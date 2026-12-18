const express=require('express');
const Employee=require('../models/Employee');
const {key,isEmail,validDate,validMeasure}=require('../lib/policy');
const {audit}=require('../lib/audit');
const router=express.Router();
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const strings=['name','email','note','department','manager','teamLead','externalId'];
const dates=['joiningDate','leavingDate','pauseUntil'];
const flags=['exclude','excludeActivity','excludeHours'];
function cleanPatch(body) {
  const patch={};
  for(const k of strings)if(body[k]!==undefined){
    if(typeof body[k]!=='string'||body[k].length>(k==='note'?2000:250))throw fail('Invalid '+k);
    patch[k]=body[k].trim();
  }
  if(patch.name!==undefined&&!patch.name)throw fail('Enter a name.');
  if(patch.email&&!isEmail(patch.email))throw fail('Enter a valid single email address.');
  for(const k of dates)if(body[k]!==undefined){
    if(body[k]!==''&&!validDate(body[k]))throw fail('Invalid '+k);
    patch[k]=body[k];
  }
  for(const k of flags)if(body[k]!==undefined){if(typeof body[k]!=='boolean')throw fail('Invalid '+k);patch[k]=body[k];}
  if(body.status!==undefined){if(!['active','inactive','pending'].includes(body.status))throw fail('Invalid status');patch.status=body.status;}
  for(const [k,max] of [['activityThreshold',100],['hoursThreshold',24]])if(body[k]!==undefined){
    if(body[k]!==null&&!validMeasure(body[k],max))throw fail('Invalid '+k);
    patch[k]=body[k];
  }
  return patch;
}
async function ensureUnique(patch,employee) {
  if(patch.name!==undefined){
    const name=key(patch.name);
    const others=await Employee.find({$or:[{lookupName:name},{aliases:name}],...(employee?{_id:{$ne:employee._id}}:{})}).lean();
    if(others.length)throw fail('This employee name or alias is already in use.',409);
    patch.lookupName=name;
  }
  if(patch.externalId){
    const existing=await Employee.findOne({externalId:patch.externalId,...(employee?{_id:{$ne:employee._id}}:{})});
    if(existing)throw fail('Tracking ID is already in use.',409);
  }
  const joining=patch.joiningDate??employee?.joiningDate;
  const leaving=patch.leavingDate??employee?.leavingDate;
  if(joining&&leaving&&leaving<joining)throw fail('Leaving date cannot be before joining date.');
}
router.get('/',async(req,res)=>res.json({employees:await Employee.find().sort({name:1}).lean()}));
router.post('/',async(req,res)=>{
  const patch=cleanPatch(req.body||{});
  if(!patch.name)throw fail('Enter a name.');
  await ensureUnique(patch);
  const employee=await Employee.create(patch);
  await audit(req.user,'employee.create',employee._id,{name:employee.name});
  res.status(201).json({employee});
});
router.patch('/bulk',async(req,res)=>{
  const ids=req.body.ids;
  if(!Array.isArray(ids)||!ids.length||ids.length>250||!ids.every(id=>typeof id==='string'&&/^[a-f0-9]{24}$/i.test(id)))throw fail('Select 1–250 employees.');
  const patch=cleanPatch(req.body.patch||{});
  if(!Object.keys(patch).length||Object.keys(patch).some(k=>!flags.includes(k)&&!['status','department','manager','teamLead','pauseUntil'].includes(k)))throw fail('Choose valid bulk changes.');
  const selectedIds=[...new Set(ids)];
  const members=await Employee.find({_id:{$in:selectedIds}}).select('_id name').lean();
  const result=await Employee.updateMany({_id:{$in:selectedIds}},{$set:patch},{runValidators:true});
  await audit(req.user,'employee.bulk',selectedIds.length+' employees',{employeeIds:selectedIds,employees:members.map(e=>({id:String(e._id),name:e.name})),patch,count:result.modifiedCount});
  res.json({updated:result.modifiedCount});
});
router.patch('/:id',async(req,res)=>{
  const patch=cleanPatch(req.body||{});
  const emp=await Employee.findById(req.params.id);
  if(!emp)throw fail('Employee not found.',404);
  await ensureUnique(patch,emp);
  const before={};
  for(const k of Object.keys(patch))before[k]=emp[k];
  if(patch.name&&key(emp.name)!==key(patch.name))patch.aliases=[...new Set([...(emp.aliases||[]),key(emp.name)])];
  Object.assign(emp,patch);await emp.save();
  await audit(req.user,'employee.update',emp._id,{name:emp.name,before,after:patch});
  res.json({employee:emp});
});
router.delete('/:id',async(req,res)=>{
  const emp=await Employee.findById(req.params.id);
  if(!emp)throw fail('Employee not found.',404);
  emp.status='inactive';await emp.save();
  await audit(req.user,'employee.deactivate',emp._id,{name:emp.name});
  res.json({ok:true});
});
router.put('/:id/leave',async(req,res)=>{
  const {date,fraction,note=''}=req.body||{};
  if(!validDate(date)||![0.5,1].includes(fraction)||typeof note!=='string'||note.length>1000)throw fail('Enter a valid leave date and duration.');
  const emp=await Employee.findById(req.params.id);
  if(!emp)throw fail('Employee not found.',404);
  emp.leaves=[...(emp.leaves||[]).filter(l=>l.date!==date),{date,fraction,note:note.trim()}];
  await emp.save();await audit(req.user,'leave.save',emp._id,{name:emp.name,date,fraction,note});res.json({employee:emp});
});
router.delete('/:id/leave/:date',async(req,res)=>{
  if(!validDate(req.params.date))throw fail('Invalid date.');
  const emp=await Employee.findById(req.params.id);if(!emp)throw fail('Employee not found.',404);
  emp.leaves=(emp.leaves||[]).filter(l=>l.date!==req.params.date);await emp.save();
  await audit(req.user,'leave.remove',emp._id,{name:emp.name,date:req.params.date});res.json({employee:emp});
});
module.exports=router;
