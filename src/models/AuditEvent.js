const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  actor: {type:String, required:true}, action: {type:String, required:true}, subject: String,
  details: mongoose.Schema.Types.Mixed, at: {type:Date,default:Date.now,index:true},
}, {versionKey:false});
module.exports = mongoose.model('AuditEvent',schema);
