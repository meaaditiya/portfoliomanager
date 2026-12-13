const mongoose = require('mongoose');

const logLineSchema = new mongoose.Schema({
  at: { type: Date, default: Date.now },
  level: { type: String, enum: ['info', 'warn', 'error'], default: 'info' },
  message: { type: String, default: '' }
}, { _id: false });

const jobRunLogSchema = new mongoose.Schema({
  jobKey: { type: String, required: true, index: true },
  jobName: { type: String, default: '' },
  status: { type: String, enum: ['running', 'success', 'failed', 'aborted', 'skipped'], default: 'running', index: true },
  trigger: { type: String, enum: ['schedule', 'manual'], default: 'schedule' },
  triggeredBy: { type: String, default: 'system' },
  startedAt: { type: Date, default: Date.now, index: true },
  endedAt: { type: Date, default: null },
  durationMs: { type: Number, default: null },
  heartbeatAt: { type: Date, default: Date.now },
  processed: { type: Number, default: 0 },
  succeeded: { type: Number, default: 0 },
  failed: { type: Number, default: 0 },
  result: { type: mongoose.Schema.Types.Mixed, default: null },
  error: { type: String, default: null },
  abortRequested: { type: Boolean, default: false },
  abortRequestedBy: { type: String, default: null },
  instanceId: { type: String, default: null },
  logs: { type: [logLineSchema], default: [] }
});

jobRunLogSchema.index({ jobKey: 1, startedAt: -1 });

module.exports = mongoose.model('JobRunLog', jobRunLogSchema);
