// Centralized React Query keys so screens stay consistent.
//
// Each "domain" is a function that returns a tuple. The hierarchy lets
// `queryClient.invalidateQueries({ queryKey: events.all })` invalidate
// every events-related query at once.

export const events = {
  all: ['events'] as const,
  lists: () => [...events.all, 'list'] as const,
  list: (params: Record<string, string | undefined> = {}) => [...events.lists(), params] as const,
  details: () => [...events.all, 'detail'] as const,
  detail: (id: string | number) => [...events.details(), String(id)] as const,
  // Hangs off detail(id) so invalidating one event refreshes its attendees too.
  attendees: (id: string | number) => [...events.detail(id), 'attendees'] as const,
  // Live Check-in (LOOP-366). The roster polls every 10 s while its screen is
  // focused; a manual check-in or undo invalidates attendance(id) so the
  // counts move at once instead of on the next tick. Under detail(id) like
  // attendees, so an event edit (which invalidates the detail) refreshes the
  // window the screen shows too.
  attendance: (id: string | number) => [...events.detail(id), 'attendance'] as const,
  // The walk-in picker's user search, keyed on the debounced query.
  attendanceSearch: (id: string | number, q: string) =>
    [...events.detail(id), 'attendance-search', q] as const,
  // The door QR's rotating token. Its own key because it refetches on the
  // token's schedule (refresh_in_ms), not the roster's.
  checkinQr: (id: string | number) => [...events.detail(id), 'checkin-qr'] as const,
  // Post-event feedback (LOOP-375). The officer's form and its anonymous
  // results are two keys because saving the form must not refetch the
  // results; sending invalidates both. `feedback` is the ATTENDEE's view
  // (GET /events/:id/feedback) -- a different endpoint and audience, so it
  // never shares a cache entry with the officer's form.
  feedbackForm: (id: string | number) => [...events.detail(id), 'feedback-form'] as const,
  feedbackResults: (id: string | number) => [...events.detail(id), 'feedback-results'] as const,
  feedback: (id: string | number) => [...events.detail(id), 'feedback'] as const,
};

export const saved = {
  all: ['saved'] as const,
  list: () => [...saved.all, 'list'] as const,
};

export const notifications = {
  all: ['notifications'] as const,
  list: () => [...notifications.all, 'list'] as const,
};

// Current user's profile (/users/me). Linked socials and the past-events
// collections hang off the same root so one invalidate refreshes the profile.
export const user = {
  all: ['user'] as const,
  me: () => [...user.all, 'me'] as const,
  // GET /users/buildings, Edit Profile's home-building picker (LOOP-340).
  // Static data, but under user.all like the rest of /users.
  buildings: () => [...user.all, 'buildings'] as const,
  socials: () => [...user.all, 'socials'] as const,
  pastEvents: () => [...user.all, 'past-events'] as const,
  // My Events grid. The params object is part of the key so switching tab,
  // search, filter or sort is a distinct cache entry; myEventsAll() is the
  // prefix to invalidate after a save/RSVP changes any of them.
  myEventsAll: () => [...user.all, 'my-events'] as const,
  myEvents: (params: Record<string, string>) => [...user.myEventsAll(), params] as const,
  // Somebody ELSE's profile (LOOP-180). Keyed by target id, so two public
  // profiles cached at once don't collide, and hung off `user.all` so the
  // existing "refresh everything about users" invalidate reaches them.
  publicProfile: (id: number | string) => [...user.all, 'public', String(id)] as const,
  // The Upcoming / Past grid. The tab is part of the key: switching tabs is a
  // different query, and publicEventsAll() is the prefix to drop after a block
  // makes the whole profile unreachable.
  publicEventsAll: (id: number | string) => [...user.all, 'public-events', String(id)] as const,
  publicEvents: (id: number | string, tab: string) => [...user.publicEventsAll(id), tab] as const,
  // Who follows a user / who they follow (LOOP-312 sheet, LOOP-307 endpoint).
  // Hung off `user.all` so a follow or unfollow anywhere -- which already
  // invalidates user queries for the counts -- refreshes the lists too. The
  // debounced search is part of the key: each query is its own paged list.
  followListAll: (id: number | string) => [...user.all, 'follow-list', String(id)] as const,
  followList: (id: number | string, kind: 'followers' | 'following', q = '') =>
    [...user.followListAll(id), kind, q] as const,
  // My personal check-in pass ("Scan a member", GET /users/me/checkin-pass).
  // A short-lived signed code: the pass screen refetches it on the server's
  // refresh_in_ms and never serves a cached one (staleTime/gcTime 0).
  checkinPass: () => [...user.all, 'checkin-pass'] as const,
  // People I've blocked (GET /users/me/blocks), Settings > Blocked accounts.
  // Under user.all so a block or unblock from a profile -- which refreshes the
  // user tree for the counts -- refreshes this list too.
  blocked: () => [...user.all, 'blocked'] as const,
};

// User settings (/settings). One row per user; `mine` is the whole thing.
export const settings = {
  all: ['settings'] as const,
  mine: () => [...settings.all, 'mine'] as const,
  // The three global toggles behind Frame 471 (LOOP-180). A sibling of
  // `mine` rather than part of it: it is a separate row, a separate endpoint,
  // and describes the orgs the user follows rather than their own account.
  followedOrgs: () => [...settings.all, 'followed-orgs'] as const,
};

// The moderation screen (/moderation/*, LOOP-402). Moderators only.
export const moderation = {
  all: ['moderation'] as const,
  queue: () => [...moderation.all, 'queue'] as const,
  item: (type: string, id: string) => [...moderation.all, 'item', type, id] as const,
};

// Org Management console (/orgs/*). `mine` backs the Manage Organizations
// list on Settings; the rest are per-org console tabs.
export const org = {
  all: ['org'] as const,
  mine: () => [...org.all, 'mine'] as const,
  // Orgs the caller follows (GET /orgs/following) -- the Orgs tab's "Your
  // Orgs" list merges it with mine(). useOrgFollow invalidates this key by
  // name after every follow / unfollow (it does not drop the whole org tree).
  following: () => [...org.all, 'following'] as const,
  // Orgs the caller is a regular MEMBER of, plus their pending join requests
  // (GET /orgs/joined, LOOP-336). The org page's Join / Leave / Withdraw
  // invalidates it; notifications read it to resolve an approved request's org.
  joined: () => [...org.all, 'joined'] as const,
  // Orgs per category (GET /orgs/category-counts) for the Orgs tab's Browse by
  // Category tiles. Under org.all so registering or re-filing an org, which
  // invalidates the tree, refreshes the counts too.
  categoryCounts: () => [...org.all, 'category-counts'] as const,
  detail: (id: number | string) => [...org.all, 'detail', String(id)] as const,
  members: (id: number | string) => [...org.all, 'members', String(id)] as const,
  // Events tab (LOOP-136). Search/filter/sort are part of the key so each
  // combination caches separately; eventsAll() is the prefix to invalidate
  // after an edit, which has to refresh every one of them.
  eventsAll: (id: number | string) => [...org.all, 'events', String(id)] as const,
  events: (id: number | string, params: Record<string, string>) =>
    [...org.eventsAll(id), params] as const,
  // analyticsAll() is the prefix across every event-filter selection, so an
  // edit that renames an event can refresh all of them at once.
  analyticsAll: (id: number | string) => [...org.all, 'analytics', String(id)] as const,
  analytics: (id: number | string, eventFilter = 'all') =>
    [...org.analyticsAll(id), eventFilter] as const,
  notificationSettings: (id: number | string) =>
    [...org.all, 'notification-settings', String(id)] as const,
  // The PUBLIC org profile (LOOP-180) — what a non-member sees. Deliberately
  // not `detail()`: that key holds the console header, which carries
  // engagement totals a non-member must never be handed, and sharing a key
  // would let one screen's cache satisfy the other's query.
  publicProfile: (id: number | string) => [...org.all, 'public', String(id)] as const,
  /**
   * Explore's paged org directory.
   *
   * Deliberately NOT `search()`, even though it calls the same endpoint.
   * org/register.tsx holds `search()` with a plain useQuery, so its cache entry
   * is one response object; this one is a useInfiniteQuery, whose entry is
   * `{ pages, pageParams }`. Sharing the key would let each screen read the
   * other's shape — a crash on whichever mounted second, and a confusing one,
   * because the URL and the payload would both look right.
   *
   * Keyed on the whole request string (query, sort, filters — LOOP-293), not
   * just the query: a keyset cursor is only valid for the sort and filters it
   * came from, so two of them sharing a cache entry would feed one's cursor to
   * the other and get INVALID_CURSOR back.
   */
  directory: (request: string) => [...org.all, 'directory', request] as const,
  // Home's "Orgs For You" row. Under org.all so anything that invalidates the
  // org tree (a follow from a profile, say) refreshes it too.
  forYou: () => [...org.all, 'for-you'] as const,
  // Home's Orgs For You "See all" list, paged. Under forYou() so anything that
  // drops the Home row drops this with it.
  forYouAll: () => [...org.forYou(), 'all'] as const,
  publicEventsAll: (id: number | string) => [...org.all, 'public-events', String(id)] as const,
  publicEvents: (id: number | string, tab: string) => [...org.publicEventsAll(id), tab] as const,
  // Who follows an org (LOOP-307). followersAll() is the prefix to drop after a
  // follow changes it; the debounced search is part of the key.
  followersAll: (id: number | string) => [...org.all, 'followers', String(id)] as const,
  followers: (id: number | string, q = '') => [...org.followersAll(id), q] as const,
  // Meeting times (LOOP-319). Members-only on the server; only ever fetched
  // for a viewer the profile says is a member.
  meetings: (id: number | string) => [...org.all, 'meetings', String(id)] as const,
  // The org page's Updates tab (LOOP-338): GET /orgs/:id/posts, paged by
  // cursor. One infinite query per org; a post, pin or delete invalidates it.
  posts: (id: number | string) => [...org.all, 'posts', String(id)] as const,
  // The console's Scheduled list (GET /orgs/:id/posts/scheduled, LOOP-386).
  // Under posts(id) on purpose: the composer's create / edit and the Updates
  // tab's delete already invalidate posts(id) as a prefix, and each of them
  // can add to or empty this list.
  scheduledPosts: (id: number | string) => [...org.posts(id), 'scheduled'] as const,
  // Join requests (LOOP-336), per status. joinRequestsAll() is the prefix an
  // approve / decline drops, since it moves a row between two status lists
  // and changes the pending count the console's Overview and People tab show.
  joinRequestsAll: (id: number | string) => [...org.all, 'join-requests', String(id)] as const,
  joinRequests: (id: number | string, status = 'pending') =>
    [...org.joinRequestsAll(id), status] as const,
  // Regular-member roster (LOOP-336), keyed on its search / activity filter.
  // The console's People tab reads counts.all off it for the Members segment.
  // How people join (LOOP-367): GET/PATCH /orgs/:orgId/join-settings. The
  // public profile carries the same fields as `join`, so a save invalidates
  // publicProfile(id) too.
  joinSettings: (id: number | string) => [...org.all, 'join-settings', String(id)] as const,
  membershipsAll: (id: number | string) => [...org.all, 'memberships', String(id)] as const,
  memberships: (id: number | string, params: Record<string, string> = {}) =>
    [...org.membershipsAll(id), params] as const,
  // "Find your organization" on the registration form (LOOP-141). The
  // DEBOUNCED query is part of the key, so each settled query caches on its
  // own and backspacing to a previous one is instant instead of a refetch.
  search: (query: string) => [...org.all, 'search', query] as const,
  // The console Overview's attention counts and latest past event
  // (GET /orgs/:orgId/overview, LOOP-381). Sending a feedback form or
  // reviewing a point request invalidates it so its rows clear at once.
  overview: (id: number | string) => [...org.all, 'overview', String(id)] as const,
  // My Orgs' Manage mode (GET /orgs/mine/attention, LOOP-381): attention rows,
  // recent updates and the officer's orgs across every team they are on.
  // Under mine(), so whatever drops the team list (a role change, leaving a
  // team) drops this too; a review done in the console is picked up by the
  // 30s staleTime on the next visit to My Orgs.
  mineAttention: () => [...org.mine(), 'attention'] as const,
  // The caller's unpaid dues across their orgs (GET /orgs/mine/dues, LOOP-340),
  // under mine() so anything refreshing "my orgs" refreshes it.
  mineDues: () => [...org.mine(), 'dues'] as const,
  // An org's dues + roster paid state (GET /orgs/:id/dues, team only).
  dues: (id: number | string) => [...org.all, 'dues', String(id)] as const,
  // Points program (LOOP-379 console, LOOP-380 member side). pointsAll(id) is
  // the prefix a settings / tier / category edit drops, because the member's
  // own total, tier and requestable list all derive from them; each key
  // below hangs off it.
  pointsAll: (id: number | string) => [...org.all, 'points', String(id)] as const,
  pointsSettings: (id: number | string) => [...org.pointsAll(id), 'settings'] as const,
  myPoints: (id: number | string) => [...org.pointsAll(id), 'me'] as const,
  pointRequestable: (id: number | string) => [...org.pointsAll(id), 'requestable'] as const,
  // The team's review queue, per status tab. pointRequestsAll() is what an
  // approve / decline drops: it moves a card between two tabs.
  pointRequestsAll: (id: number | string) => [...org.pointsAll(id), 'requests'] as const,
  pointRequests: (id: number | string, status = 'pending') =>
    [...org.pointRequestsAll(id), status] as const,
  // The org's file library (LOOP-371): GET /orgs/:orgId/files?kind=&q=. The
  // console Files tab and the org page's Files section both read it -- the
  // server filters by the viewer's audience, so one key serves both. An
  // upload, rename, audience change or delete drops filesAll(id).
  filesAll: (id: number | string) => [...org.all, 'files', String(id)] as const,
  files: (id: number | string, params: Record<string, string> = {}) =>
    [...org.filesAll(id), params] as const,
};

// Phase 3 personalized feed endpoints (/feed/*).
export const feed = {
  all: ['feed'] as const,
  home: () => [...feed.all, 'home'] as const,
  explore: (params: Record<string, string | undefined> = {}) =>
    [...feed.all, 'explore', params] as const,
  bucket: (id: string) => [...feed.all, 'bucket', id] as const,
};
