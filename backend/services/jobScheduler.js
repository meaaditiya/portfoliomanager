const cron = require('node-cron');
const JobDefinition = require('../models/jobDefinition');
const JobRunLog = require('../models/jobRunLog');
const { jobs, byKey } = require('../jobs/registry');
const runner = require('../jobs/jobRunner');
const { validate, nextRun } = require('../jobs/cronUtil');

const tasks = new Map();
const RECENT_RUNS = 20;

const fail = (message, status) => {
  const error = new Error(message);
  error.status = status;
  return error;
};

const stopTask = (key) => {
  const task = tasks.get(key);
  if (!task) return;
  try {
    task.stop();
    if (typeof task.destroy === 'function') task.destroy();
  } catch (error) {
    console.error(`[Jobs] Failed to stop ${key}:`, error.message);
  }
  tasks.delete(key);
};

const startTask = (definition) => {
  stopTask(definition.key);
  if (!definition.enabled) return;
  const job = byKey.get(definition.key);
  if (!job) return;

  const task = cron.schedule(definition.cron, () => {
    runner
      .start(job, { trigger: 'schedule', triggeredBy: 'scheduler' })
      .then((handle) => (handle ? handle.promise : null))
      .catch((error) => console.error(`[Jobs] ${job.key} failed to start:`, error.message));
  });

  tasks.set(definition.key, task);
};

const syncDefinitions = async () => {
  for (const job of jobs) {
    await JobDefinition.updateOne(
      { key: job.key },
      {
        $set: { name: job.name, description: job.description || '', defaultCron: job.defaultCron },
        $setOnInsert: { cron: job.defaultCron, enabled: job.defaultEnabled !== false }
      },
      { upsert: true }
    );
  }
};

const init = async () => {
  const recovered = await runner.recoverOrphans();
  if (recovered) console.log(`[Jobs] Marked ${recovered} interrupted run(s) as failed`);

  await syncDefinitions();

  const definitions = await JobDefinition.find({ key: { $in: jobs.map((job) => job.key) } });
  definitions.forEach(startTask);

  console.log(`[Jobs] ${tasks.size} of ${jobs.length} jobs scheduled`);
};

const presentDefinition = async (definition) => {
  const now = new Date();
  const recent = await JobRunLog.find({ jobKey: definition.key })
    .sort({ startedAt: -1 })
    .limit(RECENT_RUNS)
    .select('status startedAt durationMs trigger')
    .lean();

  const running = Boolean(definition.runningRunId && definition.lockExpiresAt && definition.lockExpiresAt > now);

  return {
    key: definition.key,
    name: definition.name,
    description: definition.description,
    cron: definition.cron,
    defaultCron: definition.defaultCron,
    enabled: definition.enabled,
    running,
    runningRunId: running ? String(definition.runningRunId) : null,
    lastRunAt: definition.lastRunAt,
    lastStatus: definition.lastStatus,
    lastDurationMs: definition.lastDurationMs,
    nextRunAt: definition.enabled ? nextRun(definition.cron, now) : null,
    recent: recent.reverse().map((run) => ({
      id: String(run._id),
      status: run.status,
      startedAt: run.startedAt,
      durationMs: run.durationMs,
      trigger: run.trigger
    }))
  };
};

const list = async () => {
  const definitions = await JobDefinition.find({ key: { $in: jobs.map((job) => job.key) } }).sort({ name: 1 });
  return Promise.all(definitions.map(presentDefinition));
};

const get = async (key) => {
  const definition = await JobDefinition.findOne({ key });
  if (!definition || !byKey.has(key)) throw fail('Job not found', 404);
  return presentDefinition(definition);
};

const updateSchedule = async (key, changes, updatedBy) => {
  const definition = await JobDefinition.findOne({ key });
  if (!definition || !byKey.has(key)) throw fail('Job not found', 404);

  if (changes.cron !== undefined) {
    const expression = String(changes.cron).trim().replace(/\s+/g, ' ');
    if (!validate(expression)) throw fail('Cron expression is not valid. Use 5 fields: minute hour day-of-month month day-of-week.', 400);
    definition.cron = expression;
  }
  if (changes.enabled !== undefined) definition.enabled = Boolean(changes.enabled);
  definition.updatedBy = updatedBy || null;

  await definition.save();
  startTask(definition);
  return presentDefinition(definition);
};

const resetSchedule = async (key, updatedBy) => {
  const definition = await JobDefinition.findOne({ key });
  if (!definition || !byKey.has(key)) throw fail('Job not found', 404);
  return updateSchedule(key, { cron: definition.defaultCron }, updatedBy);
};

const runNow = async (key, triggeredBy) => {
  const job = byKey.get(key);
  if (!job) throw fail('Job not found', 404);
  const handle = await runner.start(job, { trigger: 'manual', triggeredBy });
  handle.promise.catch((error) => console.error(`[Jobs] ${key} run error:`, error.message));
  return { runId: handle.runId };
};

const abortRun = async (runId, requestedBy) => {
  const requested = await runner.requestAbort(runId, requestedBy);
  if (!requested) throw fail('Run is not active', 409);
  return { runId, abortRequested: true };
};

module.exports = { init, list, get, updateSchedule, resetSchedule, runNow, abortRun };
