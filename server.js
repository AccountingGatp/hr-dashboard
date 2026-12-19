require('dotenv').config({ quiet: true });
const path = require('path');
const express = require('express');
const { connect, dbState } = require('./src/db');
const Employee = require('./src/models/Employee');
const Report = require('./src/models/Report');
const Setting = require('./src/models/Setting');
const Admin = require('./src/models/Admin');
const LoginAttempt = require('./src/models/LoginAttempt');
const AuditEvent = require('./src/models/AuditEvent');
const ReportRevision = require('./src/models/ReportRevision');
const { smtpConfigured } = require('./src/lib/mailer');
const { requireLogin, currentUser, ensureAdmin, authConfigError } = require('./src/lib/auth');

const app = express();
app.disable('x-powered-by');
if (process.env.VERCEL) app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const origin = req.get('origin');
    if (origin) {
      try {
        if (new URL(origin).host !== req.get('host')) return res.status(403).json({ error: 'Cross-origin request blocked.' });
      } catch { return res.status(403).json({ error: 'Invalid request origin.' }); }
    }
  }
  next();
});

let initialized;
async function prepare() {
  if (authConfigError()) return false;
  const state = await connect();
  if (!state.connected) return false;
  if (!initialized) {
    initialized = (async () => {
      await Promise.all([Admin.init(), Employee.init(), Report.init(), Setting.init(), LoginAttempt.init(), AuditEvent.init(), ReportRevision.init()]);
      await ensureAdmin();
    })().catch((err) => {
      initialized = null;
      console.error('[startup] initialization failed:', err.name);
      throw err;
    });
  }
  await initialized;
  return true;
}

app.use('/api', async (req, res, next) => {
  try {
    req.appReady = await prepare();
    if (req.path === '/status' || req.path === '/auth/logout') return next();
    if (!req.appReady) return res.status(503).json({ error: authConfigError() || dbState().error || 'Application setup is incomplete.' });
    next();
  } catch (err) {
    if (req.path === '/status') { req.appReady = false; return next(); }
    res.status(503).json({ error: 'Database initialization failed. Contact IT.' });
  }
});

app.get('/api/status', async (req, res) => {
  const ready = req.appReady;
  const user = ready ? currentUser(req) : null;
  const db = { connected: Boolean(ready), error: ready ? null : (authConfigError() || dbState().error || 'Database initialization failed. Contact IT.') };
  const missing = user ? ['MONGODB_URI', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASS'].filter((k) => !process.env[k]) : [];
  let employees = 0;
  if (ready && user) employees = await Employee.countDocuments();
  res.json({
    user, ok: Boolean(ready && smtpConfigured()), db,
    smtp: { configured: Boolean(user && smtpConfigured()), host: user ? process.env.SMTP_HOST || '' : '', user: user ? process.env.SMTP_USER || '' : '' },
    mailFrom: user ? process.env.MAIL_FROM || process.env.SMTP_USER || '' : '',
    trackerConfigured: Boolean(user && process.env.GATP_TRACKER_READ_URL),
    missingEnv: missing, employees, version: require('./package.json').version,
  });
});
app.use('/api/auth', require('./src/routes/auth'));
app.use('/api', requireLogin());
app.use('/api/hr', require('./src/routes/hr'));
app.use('/api/employees', require('./src/routes/employees'));
app.use('/api', require('./src/routes/report'));
app.use('/api/mail', require('./src/routes/mail'));
app.use('/api', (req, res) => res.status(404).json({ error: 'Endpoint not found.' }));

// Vercel serves public/ through its CDN; Express serves it in local development.
app.use(express.static(path.join(__dirname, 'public')));
app.get(/^\/(?!api).*/, (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Upload limit is 4 MiB. Split the Hubstaff export by date and try again.' });
  if (err.code === 11000) return res.status(409).json({ error: 'A concurrent update occurred. Refresh and try again.' });
  const status = err.status || (err.name === 'ValidationError' || err.name === 'CastError' ? 400 : 500);
  console.error('[error]', err.name, err.code || '');
  res.status(status).json({ error: status < 500 ? err.message : 'The server could not complete this request. Contact IT if the problem continues.' });
});
module.exports = app;
if (require.main === module && !process.env.VERCEL) {
  const port = Number(process.env.PORT || 4000);
  app.listen(port, () => console.log('HR dashboard: http://localhost:' + port));
}
