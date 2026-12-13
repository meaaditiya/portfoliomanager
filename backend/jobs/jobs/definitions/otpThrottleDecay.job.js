const otpThrottleService = require('../../services/otpThrottleService');

module.exports = {
  key: 'otp-throttle-decay',
  name: 'OTP attempt decay',
  description: 'Lowers the OTP request counter of idle emails by one for every 10 idle minutes, and releases finished locks.',
  defaultCron: '*/10 * * * *',
  timeoutMs: 2 * 60 * 1000,
  handler: async (ctx) => {
    ctx.throwIfAborted();
    const result = await otpThrottleService.decay();
    ctx.count({
      processed: result.decremented + result.locksReleased,
      succeeded: result.decremented + result.locksReleased
    });
    ctx.log('info', `Decremented ${result.decremented} counter(s), released ${result.locksReleased} lock(s), pruned ${result.pruned} idle record(s)`);
    return result;
  }
};
