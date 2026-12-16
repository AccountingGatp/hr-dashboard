const express = require('express');
const Admin = require('../models/Admin');
const LoginAttempt = require('../models/LoginAttempt');
const crypto = require('crypto');
const { hashPassword, passwordMatches, setSession, clearSession, currentUser, configuredUser } = require('../lib/auth');

const router = express.Router();

// A short delay on every attempt makes guessing passwords slow and pointless.
const pause = () => new Promise((r) => setTimeout(r, 350));

router.post('/login', async (req, res, next) => {
  try {
    await pause();
    const username = String(req.body.username || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!username || !password) return res.status(400).json({ error: 'Enter your username and password.' });

    // Shared database-backed limit, not a per-instance timer.
    const bucket = Math.floor(Date.now() / (15 * 60 * 1000));
    const key = crypto.createHash('sha256').update(String(req.ip) + ':' + bucket).digest('hex');
    let attempt;
    const filter = { key };
    const update = { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date((bucket + 2) * 15 * 60 * 1000) } };
    try { attempt = await LoginAttempt.findOneAndUpdate(filter, update, { upsert: true, new: true, setDefaultsOnInsert: false }); }
    catch (err) { if (err.code !== 11000) throw err; attempt = await LoginAttempt.findOneAndUpdate(filter, update, { new: true }); }
    if (attempt.count > 10) return res.status(429).json({ error: 'Too many sign-in attempts. Please wait 15 minutes.' });
    const admin = username === configuredUser() && password.length <= 1024 ? await Admin.findOne({ username }) : null;
    if (!admin || !passwordMatches(password, admin.salt, admin.hash)) {
      return res.status(401).json({ error: 'Wrong username or password.' });
    }

    admin.lastLoginAt = new Date();
    await admin.save();
    setSession(res, admin.username);
    res.json({ user: admin.username });
  } catch (err) {
    next(err);
  }
});

router.post('/logout', (req, res) => {
  clearSession(res);
  res.json({ ok: true });
});

router.get('/me', (req, res) => {
  res.json({ user: currentUser(req) });
});

// Change the configured account password without overwriting it on redeploy.
router.post('/password', async (req, res, next) => {
  try {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: 'Please sign in again.' });

    const { currentPassword = '', newPassword = '' } = req.body || {};
    if (String(newPassword).length < 12 || String(newPassword).length > 1024) return res.status(400).json({ error: 'Choose a password of 12–1024 characters.' });

    const admin = await Admin.findOne({ username: user });
    if (!admin || String(currentPassword).length > 1024 || !passwordMatches(currentPassword, admin.salt, admin.hash)) {
      return res.status(401).json({ error: 'The current password is not right.' });
    }

    const { salt, hash } = hashPassword(newPassword);
    admin.salt = salt;
    admin.hash = hash;
    await admin.save();
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
