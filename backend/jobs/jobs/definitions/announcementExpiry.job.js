const Announcement = require('../../models/announcementSchema');

module.exports = {
  key: 'announcement-expiry',
  name: 'Expire announcements',
  description: 'Marks announcements as expired and hides them once their expiry time has passed.',
  defaultCron: '*/15 * * * *',
  timeoutMs: 2 * 60 * 1000,
  handler: async (ctx) => {
    ctx.throwIfAborted();
    const result = await Announcement.expireOldAnnouncements();
    const modified = result.modifiedCount || 0;
    ctx.count({ processed: modified, succeeded: modified });
    ctx.log('info', `Expired ${modified} announcement(s)`);
    return { expired: modified };
  }
};
