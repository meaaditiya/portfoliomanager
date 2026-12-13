const OtpThrottle = require('../models/otpThrottle');

const MAX_ATTEMPTS = parseInt(process.env.OTP_MAX_ATTEMPTS, 10) || 3;
const LOCK_MS = (parseInt(process.env.OTP_LOCK_MINUTES, 10) || 10) * 60 * 1000;
const DECAY_MS = (parseInt(process.env.OTP_DECAY_MINUTES, 10) || 10) * 60 * 1000;
const PRUNE_AFTER_MS = 24 * 60 * 60 * 1000;

const normalizeEmail = (value) => String(value || '').trim().toLowerCase();

const baselineExpression = {
  $max: ['$lastAttemptAt', { $ifNull: ['$lastDecayAt', '$lastAttemptAt'] }]
};

const stepsExpression = (now) => ({
  $floor: { $divide: [{ $subtract: [now, baselineExpression] }, DECAY_MS] }
});

const blocked = async (doc, now) => {
  let lockedUntil = doc && doc.lockedUntil ? new Date(doc.lockedUntil) : null;
  if (!lockedUntil || lockedUntil <= now) {
    lockedUntil = new Date(now.getTime() + LOCK_MS);
    if (doc) {
      await OtpThrottle.updateOne({ email: doc.email, lockedUntil: null }, { $set: { lockedUntil } });
    }
  }
  return {
    allowed: false,
    attemptCount: doc ? doc.attemptCount : MAX_ATTEMPTS,
    remaining: 0,
    lockedUntil,
    retryAfterSeconds: Math.max(1, Math.ceil((lockedUntil.getTime() - now.getTime()) / 1000))
  };
};

const consume = async (rawEmail, purpose) => {
  const email = normalizeEmail(rawEmail);
  const now = new Date();

  await OtpThrottle.updateOne(
    { email, lockedUntil: { $lte: now } },
    { $set: { lockedUntil: null }, $min: { attemptCount: MAX_ATTEMPTS - 1 } }
  );

  const locked = await OtpThrottle.findOne({ email, lockedUntil: { $gt: now } }).lean();
  if (locked) return blocked(locked, now);

  let doc = await OtpThrottle.findOneAndUpdate(
    { email, attemptCount: { $lt: MAX_ATTEMPTS }, lockedUntil: null },
    { $inc: { attemptCount: 1 }, $set: { lastAttemptAt: now, lastDecayAt: null, lastPurpose: purpose || null } },
    { new: true }
  );

  if (!doc) {
    try {
      doc = await OtpThrottle.create({
        email,
        attemptCount: 1,
        lastAttemptAt: now,
        lastDecayAt: null,
        lastPurpose: purpose || null,
        lockedUntil: null
      });
    } catch (error) {
      if (!error || error.code !== 11000) throw error;
      const current = await OtpThrottle.findOne({ email }).lean();
      return blocked(current, now);
    }
  }

  if (doc.attemptCount >= MAX_ATTEMPTS) {
    const lockedUntil = new Date(now.getTime() + LOCK_MS);
    await OtpThrottle.updateOne({ email, lockedUntil: null }, { $set: { lockedUntil }, $inc: { totalLocks: 1 } });
    return { allowed: true, attemptCount: doc.attemptCount, remaining: 0, lockedUntil, retryAfterSeconds: 0 };
  }

  return {
    allowed: true,
    attemptCount: doc.attemptCount,
    remaining: MAX_ATTEMPTS - doc.attemptCount,
    lockedUntil: null,
    retryAfterSeconds: 0
  };
};

const decay = async (now = new Date()) => {
  const released = await OtpThrottle.updateMany(
    { lockedUntil: { $lte: now } },
    { $set: { lockedUntil: null }, $min: { attemptCount: MAX_ATTEMPTS - 1 } }
  );

  const filter = {
    attemptCount: { $gt: 0 },
    lockedUntil: null,
    lastAttemptAt: { $ne: null },
    $expr: { $gte: [stepsExpression(now), 1] }
  };

  const decremented = await OtpThrottle.updateMany(filter, [
    { $set: { _steps: stepsExpression(now), _base: baselineExpression } },
    {
      $set: {
        attemptCount: { $max: [0, { $subtract: ['$attemptCount', '$_steps'] }] },
        lastDecayAt: { $add: ['$_base', { $multiply: ['$_steps', DECAY_MS] }] }
      }
    },
    { $unset: ['_steps', '_base'] }
  ]);

  const pruned = await OtpThrottle.deleteMany({
    attemptCount: 0,
    lockedUntil: null,
    lastAttemptAt: { $lt: new Date(now.getTime() - PRUNE_AFTER_MS) }
  });

  return {
    locksReleased: released.modifiedCount || 0,
    decremented: decremented.modifiedCount || 0,
    pruned: pruned.deletedCount || 0
  };
};

const listActive = async (limit = 100) => {
  const now = new Date();
  const items = await OtpThrottle.find({ $or: [{ attemptCount: { $gt: 0 } }, { lockedUntil: { $gt: now } }] })
    .sort({ lockedUntil: -1, lastAttemptAt: -1 })
    .limit(limit)
    .lean();
  return items.map((item) => ({
    email: item.email,
    attemptCount: item.attemptCount,
    lastAttemptAt: item.lastAttemptAt,
    lockedUntil: item.lockedUntil && new Date(item.lockedUntil) > now ? item.lockedUntil : null,
    lastPurpose: item.lastPurpose,
    totalLocks: item.totalLocks
  }));
};

const unlock = async (rawEmail) => {
  const email = normalizeEmail(rawEmail);
  const result = await OtpThrottle.updateOne(
    { email },
    { $set: { attemptCount: 0, lockedUntil: null, lastDecayAt: null } }
  );
  return result.matchedCount > 0;
};

module.exports = {
  MAX_ATTEMPTS,
  LOCK_MS,
  DECAY_MS,
  normalizeEmail,
  consume,
  decay,
  listActive,
  unlock
};
