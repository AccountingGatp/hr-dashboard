const mongoose = require('mongoose');
let connecting;
let error = null;

// One connection pool per warm runtime, shared by concurrent requests.
// Failed initialization is retriable on a later request.
async function connect() {
  if (mongoose.connection.readyState === 1) return dbState();
  if (!process.env.MONGODB_URI) {
    error = 'MONGODB_URI is missing.';
    return dbState();
  }
  if (!connecting) {
    connecting = mongoose.connect(process.env.MONGODB_URI, {
      dbName: process.env.MONGODB_DB || undefined,
      serverSelectionTimeoutMS: 10000,
      maxPoolSize: 5,
      minPoolSize: 0,
      maxIdleTimeMS: 60000,
    }).then(() => { error = null; }).catch(() => {
      error = 'Could not connect to MongoDB. Check the connection string, database permissions and Atlas network access.';
      console.error('[db] connection failed');
    }).finally(() => { connecting = null; });
  }
  await connecting;
  return dbState();
}
function dbState() {
  return { connected: mongoose.connection.readyState === 1, error, readyState: mongoose.connection.readyState };
}
module.exports = { connect, dbState };
