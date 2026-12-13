const JobRunLog = require('../../models/jobRunLog');

const KEEP_DAYS = parseInt(process.env.JOBS_RUNLOG_KEEP_DAYS, 10) || 30;

module.exports = {
  key: 'job-run-log-cleanup',
  name: 'Job history cleanup',
  description: `Deletes finished job run records older than ${KEEP_DAYS} days.`,
  defaultCron: '40 3 * * *',
  timeoutMs: 5 * 60 * 1000,
  handler: async (ctx) => {
    ctx.throwIfAborted();
    const cutoff = new Date(Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000);
    const result = await JobRunLog.deleteMany({ status: { $ne: 'running' }, startedAt: { $lt: cutoff } });
    const deleted = result.deletedCount || 0;
    ctx.count({ processed: deleted, succeeded: deleted });
    ctx.log('info', `Deleted ${deleted} run record(s) older than ${KEEP_DAYS} days`);
    return { deleted };
  }
};
