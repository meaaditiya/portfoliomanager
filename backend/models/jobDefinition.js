const mongoose = require('mongoose');

const jobDefinitionSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true, trim: true },
  name: { type: String, required: true },
  description: { type: String, default: '' },
  cron: { type: String, required: true },
  defaultCron: { type: String, required: true },
  enabled: { type: Boolean, default: true },
  lastRunAt: { type: Date, default: null },
  lastStatus: { type: String, enum: ['success', 'failed', 'aborted', 'skipped', null], default: null },
  lastDurationMs: { type: Number, default: null },
  runningRunId: { type: mongoose.Schema.Types.ObjectId, default: null },
  lockExpiresAt: { type: Date, default: null },
  updatedBy: { type: String, default: null }
}, { timestamps: true });

module.exports = mongoose.model('JobDefinition', jobDefinitionSchema);
