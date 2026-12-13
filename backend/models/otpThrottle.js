const mongoose = require('mongoose');

const otpThrottleSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  attemptCount: { type: Number, default: 0, min: 0 },
  lastAttemptAt: { type: Date, default: null },
  lastDecayAt: { type: Date, default: null },
  lockedUntil: { type: Date, default: null },
  lastPurpose: { type: String, default: null },
  totalLocks: { type: Number, default: 0 }
}, { timestamps: true });

otpThrottleSchema.index({ lockedUntil: 1 });
otpThrottleSchema.index({ attemptCount: 1, lastAttemptAt: 1 });

module.exports = mongoose.model('OtpThrottle', otpThrottleSchema);
