const Message = require('../../models/message');
const Query = require('../../models/querySchema');
const ProjectRequest = require('../../models/projectRequestSchema');
const { AccessRequest } = require('../../models/Document');
const { Application } = require('../../models/Referjobschema');
const sendEmail = require('../../utils/email');
const { getEmailLayout } = require('../../EmailTemplates/emailLayout');

module.exports = {
  key: 'admin-pending-digest',
  name: 'Admin pending-items digest',
  description: 'Emails the admin a daily count of unread messages, open queries, pending access requests, project requests and referral follow-ups.',
  defaultCron: '0 9 * * *',
  timeoutMs: 5 * 60 * 1000,
  handler: async (ctx) => {
    const recipient = process.env.ADMIN_NOTIFY_EMAIL || process.env.EMAIL_USER;
    if (!recipient) throw new Error('Set ADMIN_NOTIFY_EMAIL or EMAIL_USER to receive the digest');

    const [messages, queries, accessRequests, projectRequests, followUps] = await Promise.all([
      Message.countDocuments({ status: 'unread' }),
      Query.countDocuments({ status: 'pending' }),
      AccessRequest.countDocuments({ status: 'pending' }),
      ProjectRequest.countDocuments({ status: 'pending' }),
      Application.countDocuments({ 'followUp.status': 'pending' })
    ]);

    const rows = [
      ['Unread contact messages', messages],
      ['Open queries', queries],
      ['Pending document access requests', accessRequests],
      ['Project requests waiting for acknowledgement', projectRequests],
      ['Referral follow-ups awaiting an answer', followUps]
    ];
    const total = rows.reduce((sum, row) => sum + row[1], 0);

    ctx.count({ processed: rows.length, succeeded: rows.length });

    if (total === 0) {
      ctx.log('info', 'Nothing is waiting, no email sent');
      return { sent: false, total };
    }

    const list = rows
      .filter((row) => row[1] > 0)
      .map((row) => `<li><strong>${row[1]}</strong> ${row[0].toLowerCase()}</li>`)
      .join('');

    await sendEmail(
      recipient,
      `${total} item${total === 1 ? '' : 's'} waiting for you`,
      getEmailLayout({
        title: 'Pending items',
        heading: 'Waiting for you',
        bodyHtml: `<p>Here is what needs attention in the admin console:</p><ul>${list}</ul>`
      })
    );

    ctx.log('info', `Digest sent to ${recipient} with ${total} pending item(s)`);
    return { sent: true, total, messages, queries, accessRequests, projectRequests, followUps };
  }
};
