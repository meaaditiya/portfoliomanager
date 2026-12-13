const os = require('os');
const mongoose = require('mongoose');
const JobDefinition = require('../models/jobDefinition');
const JobRunLog = require('../models/jobRunLog');

const INSTANCE_ID = `${os.hostname()}-${process.pid}`;
const LOCK_TTL_MS = 60 * 1000;
const HEARTBEAT_MS = 5 * 1000;
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
const MAX_LOG_LINES = 500;
const MAX_LOG_LENGTH = 600;

class JobAbortError extends Error {
  constructor(reason) {
    super(reason === 'timeout' ? 'Job timed out' : 'Job aborted');
    this.name = 'JobAbortError';
    this.reason = reason;
  }
}

const activeRuns = new Map();

const acquireLock = async (key) => {
  const now = new Date();
  const runId = new mongoose.Types.ObjectId();
  const definition = await JobDefinition.findOneAndUpdate(
    { key, $or: [{ runningRunId: null }, { lockExpiresAt: { $lt: now } }] },
    { $set: { runningRunId: runId, lockExpiresAt: new Date(now.getTime() + LOCK_TTL_MS) } },
    { new: true }
  );
  return definition ? runId : null;
};

const start = async (job, options = {}) => {
  const trigger = options.trigger || 'schedule';
  const triggeredBy = options.triggeredBy || 'system';

  const runId = await acquireLock(job.key);
  if (!runId) {
    if (trigger === 'manual') {
      const error = new Error('This job is already running');
      error.status = 409;
      throw error;
    }
    return null;
  }

  const startedAt = new Date();
  await JobRunLog.create({
    _id: runId,
    jobKey: job.key,
    jobName: job.name,
    status: 'running',
    trigger,
    triggeredBy,
    startedAt,
    heartbeatAt: startedAt,
    instanceId: INSTANCE_ID
  });

  const controller = new AbortController();
  const state = {
    abortReason: null,
    counts: { processed: 0, succeeded: 0, failed: 0 },
    logs: []
  };
  activeRuns.set(String(runId), { controller, state });

  const abort = (reason) => {
    if (controller.signal.aborted) return;
    state.abortReason = reason;
    controller.abort();
  };

  const log = (level, message) => {
    state.logs.push({ at: new Date(), level, message: String(message).slice(0, MAX_LOG_LENGTH) });
    if (state.logs.length > MAX_LOG_LINES) state.logs.shift();
  };

  const ctx = {
    runId: String(runId),
    signal: controller.signal,
    log,
    count: (delta = {}) => {
      state.counts.processed += delta.processed || 0;
      state.counts.succeeded += delta.succeeded || 0;
      state.counts.failed += delta.failed || 0;
    },
    throwIfAborted: () => {
      if (controller.signal.aborted) throw new JobAbortError(state.abortReason);
    },
    sleep: (ms) =>
      new Promise((resolve, reject) => {
        if (controller.signal.aborted) return reject(new JobAbortError(state.abortReason));
        const onAbort = () => {
          clearTimeout(timer);
          reject(new JobAbortError(state.abortReason));
        };
        const timer = setTimeout(() => {
          controller.signal.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        controller.signal.addEventListener('abort', onAbort, { once: true });
      })
  };

  const persistProgress = async () => {
    const now = new Date();
    const [run] = await Promise.all([
      JobRunLog.findByIdAndUpdate(
        runId,
        { $set: { heartbeatAt: now, ...state.counts, logs: state.logs } },
        { new: true, projection: { abortRequested: 1 } }
      ),
      JobDefinition.updateOne(
        { key: job.key, runningRunId: runId },
        { $set: { lockExpiresAt: new Date(now.getTime() + LOCK_TTL_MS) } }
      )
    ]);
    if (run && run.abortRequested) abort('manual');
  };

  const heartbeat = setInterval(() => {
    persistProgress().catch((error) => console.error(`[Jobs] Heartbeat failed for ${job.key}:`, error.message));
  }, HEARTBEAT_MS);

  const timeout = setTimeout(() => abort('timeout'), job.timeoutMs || DEFAULT_TIMEOUT_MS);

  const execute = async () => {
    let status = 'success';
    let result = null;
    let errorMessage = null;

    log('info', `Run started (${trigger}${trigger === 'manual' ? ` by ${triggeredBy}` : ''})`);

    try {
      const output = await job.handler(ctx);
      result = output === undefined ? null : output;
      if (controller.signal.aborted && state.abortReason === 'manual') {
        status = 'aborted';
        log('warn', 'Run finished after an abort request');
      }
    } catch (error) {
      if (error instanceof JobAbortError || controller.signal.aborted) {
        if (state.abortReason === 'timeout') {
          status = 'failed';
          errorMessage = `Timed out after ${Math.round((job.timeoutMs || DEFAULT_TIMEOUT_MS) / 1000)}s`;
          log('error', errorMessage);
        } else {
          status = 'aborted';
          log('warn', 'Run aborted');
        }
      } else {
        status = 'failed';
        errorMessage = error && error.message ? error.message : 'Unknown error';
        log('error', errorMessage);
      }
    } finally {
      clearInterval(heartbeat);
      clearTimeout(timeout);
      activeRuns.delete(String(runId));
    }

    const endedAt = new Date();
    const durationMs = endedAt.getTime() - startedAt.getTime();
    log('info', `Run ${status} in ${durationMs}ms`);

    try {
      await JobRunLog.updateOne(
        { _id: runId },
        {
          $set: {
            status,
            endedAt,
            durationMs,
            result,
            error: errorMessage,
            heartbeatAt: endedAt,
            ...state.counts,
            logs: state.logs
          }
        }
      );
      await JobDefinition.updateOne(
        { key: job.key, runningRunId: runId },
        {
          $set: {
            runningRunId: null,
            lockExpiresAt: null,
            lastRunAt: startedAt,
            lastStatus: status,
            lastDurationMs: durationMs
          }
        }
      );
    } catch (error) {
      console.error(`[Jobs] Failed to finalize ${job.key}:`, error.message);
    }

    return { runId: String(runId), status };
  };

  return { runId: String(runId), promise: execute() };
};

const requestAbort = async (runId, requestedBy) => {
  const run = await JobRunLog.findOneAndUpdate(
    { _id: runId, status: 'running' },
    { $set: { abortRequested: true, abortRequestedBy: requestedBy || 'admin' } },
    { new: true }
  );
  if (!run) return false;

  const active = activeRuns.get(String(runId));
  if (active && !active.controller.signal.aborted) {
    active.state.abortReason = 'manual';
    active.controller.abort();
  }
  return true;
};

const recoverOrphans = async () => {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - LOCK_TTL_MS * 2);

  const runs = await JobRunLog.updateMany(
    { status: 'running', heartbeatAt: { $lt: staleBefore } },
    { $set: { status: 'failed', endedAt: now, error: 'Run was interrupted because the server stopped' } }
  );

  await JobDefinition.updateMany(
    { runningRunId: { $ne: null }, lockExpiresAt: { $lt: now } },
    { $set: { runningRunId: null, lockExpiresAt: null } }
  );

  return runs.modifiedCount || 0;
};

module.exports = { start, requestAbort, recoverOrphans, JobAbortError, INSTANCE_ID };
