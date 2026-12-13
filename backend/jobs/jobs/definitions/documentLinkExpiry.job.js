const { Document } = require('../../models/Document');

module.exports = {
  key: 'document-link-expiry',
  name: 'Expire private document links',
  description: 'Deactivates private access links in the document vault once their expiry time has passed.',
  defaultCron: '*/30 * * * *',
  timeoutMs: 5 * 60 * 1000,
  handler: async (ctx) => {
    ctx.throwIfAborted();
    const now = new Date();

    const result = await Document.updateMany(
      { privateAccessLinks: { $elemMatch: { isActive: true, expiresAt: { $lt: now } } } },
      { $set: { 'privateAccessLinks.$[link].isActive': false } },
      { arrayFilters: [{ 'link.isActive': true, 'link.expiresAt': { $lt: now } }] }
    );

    const modified = result.modifiedCount || 0;
    ctx.count({ processed: modified, succeeded: modified });
    ctx.log('info', `Updated ${modified} document(s) with expired links`);
    return { documentsUpdated: modified };
  }
};
