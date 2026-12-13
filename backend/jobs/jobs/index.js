const jobScheduler = require('../services/jobScheduler');

const initJobs = async () => {
  if (process.env.JOBS_ENABLED === 'false') {
    console.log('[Jobs] Disabled by JOBS_ENABLED=false');
    return;
  }
  try {
    await jobScheduler.init();
  } catch (error) {
    console.error('[Jobs] Failed to initialize:', error);
  }
};

module.exports = { initJobs };
