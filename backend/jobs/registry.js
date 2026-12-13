const fs = require('fs');
const path = require('path');

const directory = path.join(__dirname, 'definitions');

const jobs = fs
  .readdirSync(directory)
  .filter((file) => file.endsWith('.job.js'))
  .sort()
  .map((file) => require(path.join(directory, file)))
  .filter((job) => job && job.key && job.name && job.defaultCron && typeof job.handler === 'function');

const byKey = new Map(jobs.map((job) => [job.key, job]));

module.exports = { jobs, byKey };
