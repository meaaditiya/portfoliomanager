const fs = require('fs');
const path = require('path');

const LOG_DIR = path.join(__dirname, '..', '..', 'logs');
const ARCHIVE_DIR = path.join(LOG_DIR, 'archive');
const MAX_SIZE_BYTES = (parseInt(process.env.JOBS_LOG_MAX_MB, 10) || 5) * 1024 * 1024;
const KEEP_DAYS = parseInt(process.env.JOBS_LOG_KEEP_DAYS, 10) || 30;

module.exports = {
  key: 'log-archive',
  name: 'Log archive and cleanup',
  description: 'Copies oversized log files into logs/archive, empties them, and deletes archives older than 30 days.',
  defaultCron: '10 3 * * *',
  timeoutMs: 5 * 60 * 1000,
  handler: async (ctx) => {
    await fs.promises.mkdir(ARCHIVE_DIR, { recursive: true });

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const archived = [];
    const entries = await fs.promises.readdir(LOG_DIR, { withFileTypes: true });

    for (const entry of entries) {
      ctx.throwIfAborted();
      if (!entry.isFile() || !entry.name.endsWith('.log')) continue;

      const source = path.join(LOG_DIR, entry.name);
      const stats = await fs.promises.stat(source);
      if (stats.size < MAX_SIZE_BYTES) continue;

      const target = path.join(ARCHIVE_DIR, `${path.basename(entry.name, '.log')}-${stamp}.log`);
      await fs.promises.copyFile(source, target);
      await fs.promises.truncate(source, 0);
      archived.push(entry.name);
      ctx.count({ processed: 1, succeeded: 1 });
      ctx.log('info', `Archived ${entry.name} (${Math.round(stats.size / 1024)} KB)`);
    }

    const cutoff = Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000;
    const archives = await fs.promises.readdir(ARCHIVE_DIR);
    let deleted = 0;

    for (const name of archives) {
      ctx.throwIfAborted();
      const file = path.join(ARCHIVE_DIR, name);
      const stats = await fs.promises.stat(file);
      if (stats.isFile() && stats.mtimeMs < cutoff) {
        await fs.promises.unlink(file);
        deleted += 1;
      }
    }

    ctx.log('info', `Archived ${archived.length} file(s), deleted ${deleted} old archive(s)`);
    return { archived, deleted };
  }
};
