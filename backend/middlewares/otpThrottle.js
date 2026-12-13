const otpThrottleService = require('../services/otpThrottleService');

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const otpThrottle = (purpose) => async (req, res, next) => {
  try {
    const email = otpThrottleService.normalizeEmail(req.body && req.body.email);
    if (!email || !emailPattern.test(email)) return next();

    const result = await otpThrottleService.consume(email, purpose);

    if (!result.allowed) {
      const minutes = Math.ceil(result.retryAfterSeconds / 60);
      res.set('Retry-After', String(result.retryAfterSeconds));
      return res.status(429).json({
        success: false,
        code: 'OTP_LOCKED',
        message: `Too many OTP requests for this email. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
        retryAfterSeconds: result.retryAfterSeconds,
        lockedUntil: result.lockedUntil
      });
    }

    res.set('X-OTP-Remaining', String(result.remaining));
    req.otpThrottle = result;
    return next();
  } catch (error) {
    console.error('OTP throttle error:', error);
    return res.status(500).json({ message: 'Unable to process OTP request right now. Please try again.' });
  }
};

module.exports = otpThrottle;