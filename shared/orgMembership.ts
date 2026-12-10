/**
 * Regular org membership and join methods (LOOP-336), shared by the client
 * and the Worker.
 *
 * org_members is the OFFICER team (admin | editor) and is not described here.
 * A "member" in this file is a row in org_memberships -- which officers have
 * too, so they count in the member total and can hold points.
 *
 * Dependency-free so both sides can import it.
 */

export const JOIN_METHODS = ['request', 'external', 'open'] as const;
export type JoinMethod = (typeof JOIN_METHODS)[number];
export const isJoinMethod = (v: unknown): v is JoinMethod =>
  (JOIN_METHODS as readonly unknown[]).includes(v);

export const JOIN_URL_TYPES = ['form', 'website'] as const;
export type JoinUrlType = (typeof JOIN_URL_TYPES)[number];
export const isJoinUrlType = (v: unknown): v is JoinUrlType =>
  (JOIN_URL_TYPES as readonly unknown[]).includes(v);

/**
 * What tapping an external join link means. 'officer_adds' (the default): the
 * link alone grants nothing and an admin adds them. 'user_confirms': the
 * student taps "I applied" afterwards, which queues a join request (source
 * 'external') for an admin to approve -- not membership on their word
 * (LOOP-336, migration 0039).
 */
export const JOIN_EXTERNAL_CONFIRM = ['officer_adds', 'user_confirms'] as const;
export type JoinExternalConfirm = (typeof JOIN_EXTERNAL_CONFIRM)[number];
export const isJoinExternalConfirm = (v: unknown): v is JoinExternalConfirm =>
  (JOIN_EXTERNAL_CONFIRM as readonly unknown[]).includes(v);

export const MEMBERSHIP_SOURCES = ['request', 'open', 'external', 'officer', 'added'] as const;
export type MembershipSource = (typeof MEMBERSHIP_SOURCES)[number];

/** The viewer's relationship to an org, which picks the org page's primary button. */
export type MembershipState = 'none' | 'pending' | 'member';

/**
 * Where a join request came from (migration 0039): 'in_app' is the Request To
 * Join form; 'external' is an "I applied" confirmation from an org that joins
 * people through an external form or site. Both land in the same queue.
 */
export const JOIN_REQUEST_SOURCES = ['in_app', 'external'] as const;
export type JoinRequestSource = (typeof JOIN_REQUEST_SOURCES)[number];

export const JOIN_REQUEST_STATUSES = ['pending', 'approved', 'declined'] as const;
export type JoinRequestStatus = (typeof JOIN_REQUEST_STATUSES)[number];
export const isJoinRequestStatus = (v: unknown): v is JoinRequestStatus =>
  (JOIN_REQUEST_STATUSES as readonly unknown[]).includes(v);

/**
 * Join Method limits, from the design's counters (LOOP-336): the question
 * field reads "31/140" (10463:40814) and the button label "13/24"
 * (10463:40936). 24 is also about what fits on the org page's full-width
 * button at 402 px before the label truncates. The answer has no counter in
 * the design and stays at 500.
 */
export const MAX_JOIN_QUESTION = 140;
export const MAX_JOIN_ANSWER = 500;
export const MAX_JOIN_BUTTON_LABEL = 24;

/**
 * Member activity (LOOP-359 brief default): check-ins at the org's events in
 * the last ACTIVITY_WINDOW_DAYS. 3+ Active, 1-2 Casual, 0 Inactive.
 */
export const ACTIVITY_WINDOW_DAYS = 60;
export const ACTIVITY_LEVELS = ['active', 'casual', 'inactive'] as const;
export type ActivityLevel = (typeof ACTIVITY_LEVELS)[number];
export const isActivityLevel = (v: unknown): v is ActivityLevel =>
  (ACTIVITY_LEVELS as readonly unknown[]).includes(v);

export function activityLevel(checkins: number): ActivityLevel {
  if (checkins >= 3) return 'active';
  if (checkins >= 1) return 'casual';
  return 'inactive';
}

/**
 * Officer permission summary, fixed by role (LOOP-359 brief / LOOP-362
 * default until design answers).
 */
export const OFFICER_PERMISSION_SUMMARY: Record<'admin' | 'editor', string> = {
  admin: 'All permissions',
  editor: 'Events, check-in, updates, files',
};
