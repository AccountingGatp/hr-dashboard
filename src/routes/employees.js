const express = require('express');
const Employee = require('../models/Employee');

const router = express.Router();

// List everyone on the permanent roster
router.get('/', async (req, res, next) => {
  try {
    const employees = await Employee.find().sort({ name: 1 }).lean();
    res.json({ employees });
  } catch (err) {
    next(err);
  }
});

// Add a member
router.post('/', async (req, res, next) => {
  try {
    const {
      name,
      email = '',
      exclude = false,
      excludeActivity = false,
      excludeHours = false,
      note = '',
    } = req.body || {};
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Enter a name.' });
    }
    const lookupName = String(name).trim().toLowerCase();
    const existing = await Employee.findOne({ lookupName });
    if (existing) {
      return res.status(409).json({ error: `${existing.name} is already on the list.` });
    }
    const employee = await Employee.create({
      name: String(name).trim(),
      email,
      exclude: Boolean(exclude),
      excludeActivity: Boolean(excludeActivity),
      excludeHours: Boolean(excludeHours),
      note,
    });
    res.status(201).json({ employee });
  } catch (err) {
    next(err);
  }
});

// Update name / email / any of the three exclusion switches
router.patch('/:id', async (req, res, next) => {
  try {
    const patch = {};
    ['name', 'email', 'note'].forEach((k) => {
      if (req.body[k] !== undefined) patch[k] = String(req.body[k]).trim();
    });
    // Each switch is set on its own, so toggling one never disturbs the others.
    ['exclude', 'excludeActivity', 'excludeHours'].forEach((k) => {
      if (req.body[k] !== undefined) patch[k] = Boolean(req.body[k]);
    });

    const employee = await Employee.findById(req.params.id);
    if (!employee) return res.status(404).json({ error: 'That member no longer exists.' });

    Object.assign(employee, patch);
    await employee.save();
    res.json({ employee });
  } catch (err) {
    next(err);
  }
});

// Remove a member
router.delete('/:id', async (req, res, next) => {
  try {
    await Employee.findByIdAndDelete(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
