const Message = require('../../models/message');
const Query = require('../../models/querySchema');
const JobMarker = require('../../models/jobMarker');
const sendEmail = require('../../utils/email');
const { getEmailLayout, escapeHtml } = require('../../EmailTemplates/emailLayout');

const AFTER_DAYS = parseInt(process.env.JOBS_AUTO_ACK_DAYS, 10) || 3;
const BATCH_LIMIT = 50;

const buildEmail = (name, subjectLine, reference) =>
  getEmailLayout({
    title: subjectLine,
    heading: 'Still on my list',
    bodyHtml: `
      <h2>Hi ${escapeHtml(name)},</h2>
      <p>Thank you for getting in touch. Your ${escapeHtml(reference)} reached me, and I have not been able to reply yet.</p>
      <p>I read everything that comes in and will answer personally as soon as I can. You do not need to send it again.</p>
    `
  });

const acknowledge = async (ctx, kind, doc, name, subjectLine, reference) => {
  const claimed = await JobMarker.tryAcquire(kind, doc._id, { maxAttempts: 1 });
  if (!claimed) return 'skipped';
  try {
    await sendEmail(doc.email, subjectLine, buildEmail(name, subjectLine, reference));
    return 'sent';
  } catch (error) {
    await JobMarker.release(kind, doc._id);
    ctx.log('error', `Could not email ${doc.email}: ${error.message}`);
    return 'failed';
  }
};

module.exports = {
  key: 'auto-ack-messages',
  name: 'Auto-acknowledge old messages',
  description: `Sends one holding reply to contact messages and queries that have waited more than ${AFTER_DAYS} days without an answer.`,
  defaultCron: '15 */3 * * *',
  timeoutMs: 10 * 60 * 1000,
  handler: async (ctx) => {
    const cutoff = new Date(Date.now() - AFTER_DAYS * 24 * 60 * 60 * 1000);
    const summary = { messagesSent: 0, queriesSent: 0, failed: 0, skipped: 0 };

    const messages = await Message.find({ status: 'unread', createdAt: { $lte: cutoff } })
      .sort({ createdAt: 1 })
      .limit(BATCH_LIMIT)
      .lean();
    ctx.log('info', `${messages.length} unread message(s) older than ${AFTER_DAYS} days`);

    for (const message of messages) {
      ctx.throwIfAborted();
      const outcome = await acknowledge(ctx, 'auto-ack-message', message, message.name, 'I received your message', 'message');
      ctx.count({ processed: 1, succeeded: outcome === 'sent' ? 1 : 0, failed: outcome === 'failed' ? 1 : 0 });
      if (outcome === 'sent') summary.messagesSent += 1;
      else if (outcome === 'failed') summary.failed += 1;
      else summary.skipped += 1;
      if (outcome === 'sent') await ctx.sleep(400);
    }

    const queries = await Query.find({ status: 'pending', createdAt: { $lte: cutoff } })
      .sort({ createdAt: 1 })
      .limit(BATCH_LIMIT)
      .lean();
    ctx.log('info', `${queries.length} pending query(ies) older than ${AFTER_DAYS} days`);

    for (const query of queries) {
      ctx.throwIfAborted();
      const outcome = await acknowledge(ctx, 'auto-ack-query', query, query.name, `Your query ${query.ticketId} is still open`, `query ${query.ticketId}`);
      ctx.count({ processed: 1, succeeded: outcome === 'sent' ? 1 : 0, failed: outcome === 'failed' ? 1 : 0 });
      if (outcome === 'sent') summary.queriesSent += 1;
      else if (outcome === 'failed') summary.failed += 1;
      else summary.skipped += 1;
      if (outcome === 'sent') await ctx.sleep(400);
    }

    ctx.log('info', `Sent ${summary.messagesSent} message and ${summary.queriesSent} query acknowledgements`);
    return summary;
  }
};
