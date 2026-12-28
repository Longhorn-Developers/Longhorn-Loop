// Tells a person that something was reported.
//
// Reports are only rows in D1, and nothing in the app shows them to us, so
// without this one could sit unread forever. Apple expects reported content to
// be acted on within 24 hours (Guideline 1.2).
//
// MODERATION_EMAIL is where it goes. Unset (local dev, or until someone picks
// an inbox) it only logs. It never throws: the report is already saved, and a
// mail outage must not tell the reporter that it failed.

import { DEFAULT_EMAIL_FROM, sendEmail } from '../email/send';
import type { Env } from '../worker';

export async function sendReportAlert(
  env: Env,
  report: {
    target: string;
    targetId: number;
    reasons: string[];
    description: string;
    snapshot?: string | null;
    /** Nothing automatic will answer this one, so the reader has to. */
    needsPerson: boolean;
  },
): Promise<void> {
  const what = `${report.target} ${report.targetId}`;
  console.log(`[report] ${what} reported: ${report.reasons.join(', ')}`);
  if (!env.MODERATION_EMAIL) return;

  // Plain text only. The description and snapshot are written by users, so
  // nothing here should ever be read as markup. The reporter is left out: the
  // reader needs to judge the content, and can look them up if it matters.
  const text = [
    `Reported: ${what}`,
    `Reasons: ${report.reasons.join(', ')}`,
    ...(report.needsPerson ? ['The automatic check can’t judge this one. Please look at it.'] : []),
    '',
    'What they said:',
    report.description,
    ...(report.snapshot ? ['', 'What was reported:', report.snapshot] : []),
  ].join('\n');

  try {
    await sendEmail(env, {
      to: env.MODERATION_EMAIL,
      from: env.EMAIL_FROM || DEFAULT_EMAIL_FROM,
      subject: `Loop report${report.needsPerson ? ' (needs a person)' : ''}: ${what}`,
      text,
      html: `<pre style="white-space: pre-wrap; font-family: sans-serif">${text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')}</pre>`,
    });
  } catch (error) {
    console.error(`[report] could not email the report about ${what}`, error);
  }
}
