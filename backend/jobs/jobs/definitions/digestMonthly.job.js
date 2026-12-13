const { sendDigest } = require('../../services/digestService');

module.exports = {
  key: 'digest-monthly',
  name: 'Newsletter digest (monthly)',
  description: 'Sends the monthly blog digest to newsletter subscribers on the first of each month.',
  defaultCron: '30 3 1 * *',
  timeoutMs: 30 * 60 * 1000,
  handler: async (ctx) => {
    ctx.throwIfAborted();
    const result = await sendDigest({ period: 'monthly', triggeredBy: 'cron' });

    if (result.skipped) {
      ctx.log('info', `Skipped: ${result.reason}`);
      return { skipped: true, reason: result.reason };
    }

    ctx.count({ processed: (result.successCount || 0) + (result.failCount || 0), succeeded: result.successCount || 0, failed: result.failCount || 0 });
    ctx.log('info', `Sent issue #${result.issueNumber} to ${result.successCount} subscriber(s)`);
    return { skipped: false, issueNumber: result.issueNumber, successCount: result.successCount, failedCount: result.failCount || 0 };
  }
};
