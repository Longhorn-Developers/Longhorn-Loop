/**
 * What can be reported besides an event, and why. Shared so the form can't
 * offer a reason the server would reject.
 *
 * Events have their own route, table and reason list (POST /events/:id/report);
 * the codes that overlap are spelled the same on purpose.
 */

export const REPORT_TARGETS = ['user', 'org', 'post'] as const;
export type ReportTarget = (typeof REPORT_TARGETS)[number];

export const isReportTarget = (value: unknown): value is ReportTarget =>
  (REPORT_TARGETS as readonly unknown[]).includes(value);

export const REPORT_REASONS_BY_TARGET: Record<ReportTarget, { code: string; label: string }[]> = {
  user: [
    { code: 'harassment', label: 'Harassment or bullying' },
    { code: 'impersonation', label: 'Pretending to be someone else' },
    { code: 'inappropriate', label: 'Inappropriate photo, name or bio' },
    { code: 'troll_spam', label: 'Spam or a fake account' },
    { code: 'other', label: 'Concern not listed' },
  ],
  org: [
    { code: 'violent_harmful', label: 'Violent, hateful or harmful' },
    { code: 'impersonation', label: 'Not the real organization' },
    { code: 'inappropriate', label: 'Inappropriate photo or description' },
    { code: 'troll_spam', label: 'Spam or a fake organization' },
    { code: 'other', label: 'Concern not listed' },
  ],
  post: [
    { code: 'violent_harmful', label: 'Violent, hateful or harmful' },
    { code: 'harassment', label: 'Harassment or bullying' },
    { code: 'misinformation', label: 'Misinformation' },
    { code: 'troll_spam', label: 'Spam or a scam' },
    { code: 'other', label: 'Concern not listed' },
  ],
};

export const MAX_REPORT_DESCRIPTION = 2000;
