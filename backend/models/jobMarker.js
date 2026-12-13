const mongoose = require('mongoose');

const jobMarkerSchema = new mongoose.Schema({
  kind: { type: String, required: true },
  refId: { type: String, required: true },
  attempts: { type: Number, default: 0 },
  lastAt: { type: Date, default: Date.now },
  createdAt: { type: Date, default: Date.now, expires: '90d' }
});

jobMarkerSchema.index({ kind: 1, refId: 1 }, { unique: true });

jobMarkerSchema.statics.tryAcquire = async function (kind, refId, options = {}) {
  const maxAttempts = options.maxAttempts || 1;
  const minGapMs = options.minGapMs || 0;
  const now = new Date();
  const id = String(refId);

  const bumped = await this.findOneAndUpdate(
    { kind, refId: id, attempts: { $lt: maxAttempts }, lastAt: { $lte: new Date(now.getTime() - minGapMs) } },
    { $inc: { attempts: 1 }, $set: { lastAt: now } },
    { new: true }
  );
  if (bumped) return true;

  try {
    await this.create({ kind, refId: id, attempts: 1, lastAt: now });
    return true;
  } catch (error) {
    if (error && error.code === 11000) return false;
    throw error;
  }
};

jobMarkerSchema.statics.release = async function (kind, refId) {
  await this.updateOne({ kind, refId: String(refId), attempts: { $gt: 0 } }, { $inc: { attempts: -1 } });
};

module.exports = mongoose.model('JobMarker', jobMarkerSchema);
