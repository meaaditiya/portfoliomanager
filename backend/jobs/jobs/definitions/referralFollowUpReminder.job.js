const { Application } = require('../../models/Referjobschema');
const JobMarker = require('../../models/jobMarker');
const sendEmail = require('../../utils/email');
const { getEmailLayout, escapeHtml } = require('../../EmailTemplates/emailLayout');

const WAIT_DAYS = parseInt(process.env.JOBS_FOLLOWUP_REMINDER_DAYS, 10) || 3;
const MAX_REMINDERS = 2;
const BATCH_LIMIT = 50;

const buildEmail = (application) => {
  const role = application.postingSnapshot && application.postingSnapshot.roleTitle;
  const company = application.postingSnapshot && application.postingSnapshot.companyName;
  const target = role && company ? `${role} at ${company}` : 'your application';
  return getEmailLayout({
    title: 'Your application is waiting on your answers',
    heading: 'A few answers are still needed',
    bodyHtml: `
      <h2>Hi ${escapeHtml(application.applicantName)},</h2>
      <p>I asked for some extra information about <strong>${escapeHtml(target)}</strong> and have not received it yet.</p>
      <p><strong>Application ID:</strong> ${escapeHtml(application.applicationId)}</p>
      <p>Please sign in, open <strong>My Applications</strong> and answer the additional questions so I can continue.</p>
    `
  });
};

module.exports = {
  key: 'referral-followup-reminder',
  name: 'Referral follow-up reminders',
  description: `Reminds applicants who have not answered a follow-up questionnaire for ${WAIT_DAYS} days. At most ${MAX_REMINDERS} reminders per application.`,
  defaultCron: '0 10 * * *',
  timeoutMs: 10 * 60 * 1000,
  handler: async (ctx) => {
    const gapMs = WAIT_DAYS * 24 * 60 * 60 * 1000;
    const cutoff = new Date(Date.now() - gapMs);

    const applications = await Application.find({
      'followUp.status': 'pending',
      'followUp.requestedAt': { $lte: cutoff }
    })
      .sort({ 'followUp.requestedAt': 1 })
      .limit(BATCH_LIMIT)
      .lean();

    ctx.log('info', `${applications.length} application(s) with unanswered follow-ups`);

    let sent = 0;
    let failed = 0;

    for (const application of applications) {
      ctx.throwIfAborted();
      const claimed = await JobMarker.tryAcquire('followup-reminder', application._id, {
        maxAttempts: MAX_REMINDERS,
        minGapMs: gapMs
      });
      if (!claimed) continue;

      ctx.count({ processed: 1 });
      try {
        await sendEmail(application.applicantEmail, 'Your application is waiting on your answers', buildEmail(application));
        sent += 1;
        ctx.count({ succeeded: 1 });
        await ctx.sleep(400);
      } catch (error) {
        failed += 1;
        ctx.count({ failed: 1 });
        await JobMarker.release('followup-reminder', application._id);
        ctx.log('error', `Reminder to ${application.applicationId} failed: ${error.message}`);
      }
    }

    ctx.log('info', `Sent ${sent} reminder(s), ${failed} failed`);
    return { sent, failed };
  }
};
