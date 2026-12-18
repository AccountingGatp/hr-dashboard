const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  reportDate: {type:String,required:true,index:true}, version: {type:String,required:true},
  report: {type:mongoose.Schema.Types.Mixed,required:true}, actor:String, at:{type:Date,default:Date.now},
}, {versionKey:false});
schema.index({reportDate:1,version:1},{unique:true});
module.exports = mongoose.model('ReportRevision',schema);
