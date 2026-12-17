const crypto = require('crypto');
const Admin = require('../models/Admin');

const COOKIE = 'defr_session';
const HOURS = Math.min(24, Math.max(1, Number(process.env.SESSION_HOURS) || 12));
const configuredUser = () => String(process.env.ADMIN_USER || '').trim().toLowerCase();
function validPassword(value) {
  return typeof value === 'string' && Boolean(value.trim()) && value.length <= 1024;
}
function authConfigError() {
  if (!configuredUser() || !validPassword(process.env.ADMIN_PASS) || String(process.env.SESSION_SECRET || '').length < 32) return 'IT must configure ADMIN_USER, ADMIN_PASS and SESSION_SECRET (32+ characters).';
  return null;
}
const secureCookie = () => process.env.VERCEL || process.env.NODE_ENV === 'production' ? '; Secure' : '';

/* ---------------- passwords ---------------- */

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}

function passwordMatches(password, salt, hash) {
  const attempt = crypto.scryptSync(String(password), salt, 64);
  const stored = Buffer.from(hash, 'hex');
  return stored.length === attempt.length && crypto.timingSafeEqual(stored, attempt);
}

/* ---------------- signed cookie ---------------- */

function secret() {
  if (authConfigError()) throw new Error('Authentication is not configured.');
  return process.env.SESSION_SECRET;
}

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  return `${body}.${mac}`;
}

function verify(token) {
  if (authConfigError() || !token || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return null;
  const [body, mac] = token.split('.');
  const expected = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  if (mac.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!payload.exp || payload.exp < Date.now() || payload.user !== configuredUser()) return null;
    return payload;
  } catch (_) {
    return null;
  }
}

function readCookie(req) {
  const raw = req.headers.cookie || '';
  const found = raw
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${COOKIE}=`));
  try { return found ? decodeURIComponent(found.slice(COOKIE.length + 1)) : null; } catch { return null; }
}

function setSession(res, username) {
  const token = sign({ user: username, exp: Date.now() + HOURS * 3600 * 1000 });
  res.setHeader(
    'Set-Cookie',
    `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${HOURS * 3600}${secureCookie()}`
  );
}

function clearSession(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureCookie()}`);
}

function currentUser(req) {
  const payload = verify(readCookie(req));
  return payload ? payload.user : null;
}

/** Blocks every API route except the ones listed as open. */
function requireLogin(openPaths = []) {
  return (req, res, next) => {
    if (openPaths.includes(req.path)) return next();
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: 'Please sign in again.' });
    req.user = user;
    next();
  };
}

/* ---------------- first-run account ---------------- */

async function ensureAdmin() {
  const configError = authConfigError();
  if (configError) throw new Error(configError);
  const username = configuredUser();
  const password = process.env.ADMIN_PASS;
  const { salt, hash } = hashPassword(password);
  // Atomic upsert allows concurrent cold starts. Never overwrite an existing
  // strong password, but replace the old local default if present.
  try {
    await Admin.updateOne({ username }, { $setOnInsert: { username, salt, hash } }, { upsert: true });
  } catch (err) { if (err.code !== 11000) throw err; }
  const existing = await Admin.findOne({ username });
  if (existing && passwordMatches('2026', existing.salt, existing.hash)) {
    await Admin.updateOne({ _id: existing._id, hash: existing.hash }, { $set: { salt, hash } });
  }
}

module.exports = {
  hashPassword,
  passwordMatches,
  setSession,
  clearSession,
  currentUser,
  requireLogin,
  ensureAdmin,
  authConfigError,
  configuredUser,
  validPassword,
};
