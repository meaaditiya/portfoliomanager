const { Email, EmailTemplate } = require('../../models/emailSchema');
const JobMarker = require('../../models/jobMarker');
const sendEmail = require('../../utils/email');
const getEmailTemplate = require('../../EmailTemplates/getEmailTemplate');

const MAX_ATTEMPTS = 3;
const GAP_MS = 30 * 60 * 1000;
const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const BATCH_LIMIT = 25;

const renderHtml = async (record) => {
  if (record.templateId) {
    const template = await EmailTemplate.findById(record.templateId).lean();
    if (template) {
      return template.htmlContent
        .replace('{{subject}}', record.subject)
        .replace('{{message}}', record.message)
        .replace('{{senderName}}', 'Aaditiya Tyagi')
        .replace('{{receiverName}}', 'Valued User');
    }
  }
  return getEmailTemplate(record.subject, record.message);
};

module.exports = {
  key: 'email-retry',
  name: 'Retry failed emails',
  description: 'Retries emails recorded as failed in the last 7 days, up to 3 attempts each. Emails with attachments are skipped.',
  defaultCron: '*/30 * * * *',
  timeoutMs: 10 * 60 * 1000,
  handler: async (ctx) => {
    const records = await Email.find({
      status: 'failed',
      sentAt: { $gte: new Date(Date.now() - WINDOW_MS) },
      $or: [{ attachments: { $size: 0 } }, { attachments: { $exists: false } }]
    })
      .sort({ sentAt: 1 })
      .limit(BATCH_LIMIT)
      .lean();

    ctx.log('info', `${records.length} failed email(s) eligible`);

    let recovered = 0;
    let stillFailing = 0;

    for (const record of records) {
      ctx.throwIfAborted();
      const claimed = await JobMarker.tryAcquire('email-retry', record._id, { maxAttempts: MAX_ATTEMPTS, minGapMs: GAP_MS });
      if (!claimed) continue;

      ctx.count({ processed: 1 });
      try {
        await sendEmail(record.to, record.subject, await renderHtml(record));
        await Email.updateOne({ _id: record._id }, { $set: { status: 'sent', sentAt: new Date() } });
        recovered += 1;
        ctx.count({ succeeded: 1 });
        await ctx.sleep(400);
      } catch (error) {
        stillFailing += 1;
        ctx.count({ failed: 1 });
        ctx.log('warn', `Retry to ${record.to} failed: ${error.message}`);
      }
    }

    ctx.log('info', `Recovered ${recovered}, still failing ${stillFailing}`);
    return { recovered, stillFailing };
  }
};
