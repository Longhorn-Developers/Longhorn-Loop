// Where a notification leads when it is tapped (LOOP-346).
//
// One function so the in-app list and push taps (components/PushTaps.tsx) can't
// disagree. No imports, so it can be checked outside the app.

export type NotificationTarget = {
  type: string;
  eventId?: number | null;
  orgId?: number | null;
};

/** Types that open the event they are about. */
const EVENT_TYPES = new Set([
  'event_reminder',
  'event_cancelled',
  'event_changed',
  'event_announcement',
  'org_new_event',
  // Officers manage an event from a sheet, not a route, so there is nothing
  // else to link to yet.
  'org_headcount',
]);

/**
 * Org types (LOOP-367). Rows carry `org_id` since migration 0038. Older ones
 * may not, and the screen then finds the org by name before asking again.
 */
const ORG_PATHS: Record<string, (orgId: number) => string> = {
  org_join_request: (id) => `/org/${id}?tab=people&segment=requests`,
  org_role_change: (id) => `/org/${id}`,
  org_invite: (id) => `/org/${id}`,
  org_point_request: (id) => `/org/${id}/point-requests`,
  org_point_request_decided: (id) => `/org/${id}/points`,
  org_points_awarded: (id) => `/org/${id}/points`,
  org_join_approved: (id) => `/org/${id}/profile`,
  org_new_post: (id) => `/org/${id}/profile?tab=updates`,
};

export function isOrgNotification(type: string): boolean {
  // Not `in`, which would also match names every object has, like 'toString'.
  return Object.prototype.hasOwnProperty.call(ORG_PATHS, type);
}

/** The path to open, or null to stay put: an unknown type or a missing id. */
export function routeForNotification({ type, eventId, orgId }: NotificationTarget): string | null {
  if (type === 'event_feedback_request') {
    // LOOP-375: the invitation to answer the event's form.
    return eventId ? `/event/${eventId}/feedback` : null;
  }
  // LOOP-402: suspended, or no longer. Settings says which, and until when.
  if (type === 'account') return '/settings';
  if (type === 'moderation') {
    // LOOP-402: the post it is about, where its author can edit it.
    if (eventId) return `/event/${eventId}`;
    return orgId ? `/org/${orgId}/profile?tab=updates` : null;
  }
  if (EVENT_TYPES.has(type)) return eventId ? `/event/${eventId}` : null;
  if (isOrgNotification(type)) return orgId ? ORG_PATHS[type](orgId) : null;
  return null;
}

/** Screens on the root stack. Everything else a notification opens is in a tab. */
export function isRootScreen(path: string): path is '/notifications' | '/settings' {
  return path === '/notifications' || path === '/settings';
}
