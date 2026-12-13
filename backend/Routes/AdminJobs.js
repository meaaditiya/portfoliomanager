const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const authenticateToken = require('../middlewares/authMiddleware');
const isSuperAdmin = require('../middlewares/isSuperAdmin');
const jobScheduler = require('../services/jobScheduler');
const otpThrottleService = require('../services/otpThrottleService');
const JobRunLog = require('../models/jobRunLog');

const actor = (req) => (req.user && (req.user.email || req.user.admin_id || req.user.id)) || 'admin';

const handle = (action) => async (req, res) => {
  try {
    await action(req, res);
  } catch (error) {
    const status = error.status || 500;
    if (status === 500) console.error('Admin jobs error:', error);
    res.status(status).json({ message: status === 500 ? 'Something went wrong' : error.message });
  }
};

const requireObjectId = (value) => {
  if (!mongoose.isValidObjectId(value)) {
    const error = new Error('Invalid run id');
    error.status = 400;
    throw error;
  }
};

router.get('/api/admin/jobs', authenticateToken, handle(async (req, res) => {
  const jobs = await jobScheduler.list();
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const failedLast24h = await JobRunLog.countDocuments({ status: 'failed', startedAt: { $gte: since } });

  res.json({
    jobs,
    summary: {
      total: jobs.length,
      enabled: jobs.filter((job) => job.enabled).length,
      running: jobs.filter((job) => job.running).length,
      failedLast24h
    }
  });
}));

router.get('/api/admin/jobs/:key', authenticateToken, handle(async (req, res) => {
  res.json(await jobScheduler.get(req.params.key));
}));

router.post('/api/admin/jobs/:key/run', authenticateToken, isSuperAdmin, handle(async (req, res) => {
  const result = await jobScheduler.runNow(req.params.key, actor(req));
  res.status(202).json(result);
}));

router.put('/api/admin/jobs/:key/schedule', authenticateToken, isSuperAdmin, handle(async (req, res) => {
  const { cron, enabled } = req.body || {};
  const changes = {};
  if (cron !== undefined) changes.cron = cron;
  if (enabled !== undefined) changes.enabled = enabled;
  res.json(await jobScheduler.updateSchedule(req.params.key, changes, actor(req)));
}));

router.post('/api/admin/jobs/:key/pause', authenticateToken, isSuperAdmin, handle(async (req, res) => {
  res.json(await jobScheduler.updateSchedule(req.params.key, { enabled: false }, actor(req)));
}));

router.post('/api/admin/jobs/:key/resume', authenticateToken, isSuperAdmin, handle(async (req, res) => {
  res.json(await jobScheduler.updateSchedule(req.params.key, { enabled: true }, actor(req)));
}));

router.post('/api/admin/jobs/:key/reset-schedule', authenticateToken, isSuperAdmin, handle(async (req, res) => {
  res.json(await jobScheduler.resetSchedule(req.params.key, actor(req)));
}));

router.get('/api/admin/job-runs', authenticateToken, handle(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const filter = {};
  if (req.query.jobKey) filter.jobKey = String(req.query.jobKey);
  if (req.query.status) filter.status = String(req.query.status);

  const [runs, total] = await Promise.all([
    JobRunLog.find(filter).sort({ startedAt: -1 }).skip((page - 1) * limit).limit(limit).select('-logs').lean(),
    JobRunLog.countDocuments(filter)
  ]);

  res.json({ runs, total, page, pages: Math.max(1, Math.ceil(total / limit)) });
}));

router.get('/api/admin/job-runs/:runId', authenticateToken, handle(async (req, res) => {
  requireObjectId(req.params.runId);
  const run = await JobRunLog.findById(req.params.runId).lean();
  if (!run) return res.status(404).json({ message: 'Run not found' });
  res.json(run);
}));

router.post('/api/admin/job-runs/:runId/abort', authenticateToken, isSuperAdmin, handle(async (req, res) => {
  requireObjectId(req.params.runId);
  res.json(await jobScheduler.abortRun(req.params.runId, actor(req)));
}));

router.get('/api/admin/otp-throttle', authenticateToken, handle(async (req, res) => {
  const items = await otpThrottleService.listActive(100);
  res.json({
    items,
    config: {
      maxAttempts: otpThrottleService.MAX_ATTEMPTS,
      lockMinutes: Math.round(otpThrottleService.LOCK_MS / 60000),
      decayMinutes: Math.round(otpThrottleService.DECAY_MS / 60000)
    }
  });
}));

router.post('/api/admin/otp-throttle/unlock', authenticateToken, isSuperAdmin, handle(async (req, res) => {
  const email = otpThrottleService.normalizeEmail(req.body && req.body.email);
  if (!email) return res.status(400).json({ message: 'Email is required' });
  const found = await otpThrottleService.unlock(email);
  if (!found) return res.status(404).json({ message: 'No throttle record for this email' });
  res.json({ email, unlocked: true });
}));

module.exports = router;