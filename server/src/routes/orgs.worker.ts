// Organization management console routes (LOOP-183, Events tab LOOP-136).
//
// Covers all three console tabs plus the shared header. Per-event engagement
// counters are LOOP-129 — this file deliberately reads the denormalized
// counters that ticket maintains (events.view_count / rsvp_count /
// save_count) rather than recomputing them.
//
// One boundary worth naming: the Events tab READS from here but WRITES through
// PATCH /events/:id in events.worker.ts. Editing an event is an event
// operation that happens to have been reached from an org screen, and putting
// it here would mean a second copy of the create path's validators.
//
// Authorization model, applied by requireOrgRole below:
//   admin  — manage roles, remove editors, invite, edit notification settings
//   editor — read the console, manage events; cannot manage people
// Everything here is org-scoped: membership in one org grants nothing in
// another, so every handler resolves the caller's role for the org in the URL.

import { Hono, type Context } from 'hono';
import {
  isProfileEventFilter,
  isPublicProfileTab,
  PROFILE_EVENT_FILTERS,
  PUBLIC_PROFILE_TABS,
} from '../../../shared/profileEventFilters';
import { MAX_BIO, normalizeBio } from '../../../shared/bio';
import { getAuthUser, getUserId } from '../lib/utils';
import { redeemPendingOrgInvites } from '../lib/orgInvites';
import { DEFAULT_EMAIL_FROM, sendEmail } from '../email/send';
import { orgInviteEmail, orgVerificationEmail } from '../email/templates';
// "Has this event ended?" is answered in exactly one place in the codebase.
// These are SQL fragments assuming the events table is aliased `e`; they were
// module-private until LOOP-240 needed the same answer over here.
import { PAST_EVENT_CONDITION, UPCOMING_CONDITION } from './users.worker';
import type { Env } from '../worker';
import {
  ORG_CATEGORIES,
  ORG_EMAIL_MISMATCH,
  ORG_EMAIL_NOT_ON_FILE,
  ORG_REFRESH_MIN_INTERVAL_MS,
  ORG_SEARCH_DEFAULT_SORT,
  ORG_SEARCH_LIMIT,
  ORG_SEARCH_MAX_LIMIT,
  ORG_SEARCH_MIN_QUERY,
  ORG_SORT_OPTIONS,
  isOrgCategory,
  isOrgSort,
  type OrgCategory,
  type OrgClaimState,
  type OrgSortOption,
} from '../../../shared/orgRegistration';
import { refreshOrgContactEmail } from '../scrapers/hornslinkOrgs';
import { UT_EMAIL_ERROR, isAllowedUTEmail } from '../../../shared/utEmail';
import { decodeCursor, encodeCursor } from '../lib/cursor';
import { InvalidCursorError, listOrgFollowers } from '../lib/followLists';
import {
  countMeetings,
  createMeeting,
  deleteMeeting,
  listMeetings,
  updateMeeting,
} from '../lib/orgMeetings';
import { MAX_MEETINGS_PER_ORG, validateMeeting } from '../../../shared/orgMeetings';
import { SQL_NOW_ISO } from '../lib/eventDatetime';
import { checkinWindow } from '../lib/checkinToken';
import { resolveBuilding } from '../lib/utBuildings';
import { NOT_DRAFT_CONDITION, presentEventDates } from '../lib/eventVisibility';
import { ORG_EVENT_TABS, isOrgEventTab, type OrgEventTab } from '../../../shared/eventStatus';
import { profileEventFilterClause } from '../lib/profileEventFilter';
import {
  createOrgPost,
  deleteOrgPost,
  deleteScheduledPost,
  getOrgPostRow,
  listOrgPosts,
  listScheduledPosts,
  notifyPublished,
  publishPost,
  postFor,
  toPost,
  updateOrgPost,
  updateScheduledPost,
  visiblePost,
  type PostViewer,
} from '../lib/orgPosts';
import { attachPolls, castVote } from '../lib/orgPolls';
import { imageUploadProblem, isFileLike, putImageBytes } from '../lib/images';
import {
  ORG_POSTS_MAX_PAGE_SIZE,
  ORG_POSTS_PAGE_SIZE,
  MAX_POLL_OPTIONS,
  MIN_POLL_OPTIONS,
  validateOrgPost,
  type OrgPost,
  type OrgPostAudience,
  type OrgPostInput,
} from '../../../shared/orgPosts';
import {
  MAX_ORG_SOCIALS,
  validateContactEmail,
  validateOfficerTitle,
} from '../../../shared/orgContact';
import { getSocialPlatform } from '../../../shared/socialPlatforms';
import { checkExternalUrlInput, MAX_EXTERNAL_URL_LENGTH } from '../../../shared/externalUrl';
import { isDuesDate, MAX_DUES_CENTS, MAX_DUES_LABEL } from '../../../shared/orgDues';
import {
  ACTIVITY_LEVELS,
  activityLevel,
  isActivityLevel,
  isJoinExternalConfirm,
  isJoinMethod,
  isJoinRequestStatus,
  isJoinUrlType,
  JOIN_EXTERNAL_CONFIRM,
  JOIN_METHODS,
  JOIN_URL_TYPES,
  MAX_JOIN_ANSWER,
  MAX_JOIN_BUTTON_LABEL,
  MAX_JOIN_QUESTION,
  type ActivityLevel,
} from '../../../shared/orgMembership';
import { parseStoredAvatarConfig } from '../../../shared/avatar';
import {
  joinApprovedNotificationStatement,
  MEMBER_CHECKINS_SQL,
  notifyAdminsOfJoinRequest,
  officerMembershipStatement,
  viewerMembership,
} from '../lib/orgMemberships';
import { generateCode } from '../lib/generateCode';
import { orgIsActiveSql } from '../lib/orgActivity';
import { orgListColumnsSql } from '../lib/orgListSql';
import { recommendOrgs } from '../lib/orgRecommendations';
import { deleteOrg } from '../lib/orgDeletion';
import { listTiers, memberPointTotals, pointsEnabled, userPointsInOrgs } from '../lib/orgPoints';
import { tierProgress } from '../../../shared/orgPoints';
import { orgNameMatches } from '../../../shared/orgDeletion';
import { INSIGHT_RANGES, isInsightRange } from '../../../shared/orgInsights';
import type { ModerationResult } from '../../../shared/moderation';
import { computeInsights, eventFunnel } from '../lib/orgInsights';
import { moderate } from '../lib/moderation';
import { refuseIfSuspended } from '../lib/moderation/accounts';
import { appealResponse, fileAppeal } from '../lib/moderation/appeals';
import { initialState, isEnforcing } from '../lib/moderation/config';
import { setState } from '../lib/moderation/state';
import { EVENT_IN_FEEDS, EVENT_NOT_HIDDEN } from '../lib/moderation/visibility';
import {
  isSocialPlatformId,
  probeSocialUrl,
  socialUrlErrorMessage,
  validateSocialUrl,
} from '../lib/socialLinks';
import { notificationStatement } from '../lib/notifications';

export const orgRoutes = new Hono<{ Bindings: Env }>();

type OrgRole = 'admin' | 'editor';

/**
 * Resolve the caller and their role in :orgId.
 *
 * Returns a discriminated result rather than throwing so each handler can pick
 * its own failure response — some need 401 vs 403 vs 404 to differ.
 *
 * Exported for routes/points.worker.ts (LOOP-369 / LOOP-373), which mounts on
 * /orgs too and must apply the same officer-team gate.
 */
export async function resolveMembership(c: {
  req: { header: (k: string) => string | undefined; param: (k: string) => string };
  env: Env;
}): Promise<
  | { ok: true; userId: number; orgId: number; role: OrgRole }
  | { ok: false; status: 400 | 401 | 403 | 404; error: string }
> {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return { ok: false, status: 401, error: 'UNAUTHORIZED' };

  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return { ok: false, status: 404, error: 'USER_NOT_FOUND' };

  const orgId = parseInt(c.req.param('orgId'), 10);
  if (Number.isNaN(orgId)) return { ok: false, status: 400, error: 'INVALID_ORG_ID' };

  const row = await c.env.DB.prepare(
    'SELECT role FROM org_members WHERE org_id = ? AND user_id = ?',
  )
    .bind(orgId, userId)
    .first();

  // 403 rather than 404: the org may well exist, the caller just isn't in it.
  // Leaking existence here is fine — orgs are public entities in this app.
  if (!row) return { ok: false, status: 403, error: 'NOT_A_MEMBER' };

  return { ok: true, userId, orgId, role: row.role as OrgRole };
}

// GET /orgs/mine -- every org the caller belongs to.
//
// Backs the "Manage Organizations" list on the Settings entry point
// (LOOP-184), which shows each org with the caller's role and its event count.
//
// MUST stay above the /:orgId routes: Hono matches in definition order, so
// declaring it later would let /:orgId capture "mine" as an org id and fail
// with INVALID_ORG_ID.
orgRoutes.get('/mine', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 404);

  // Redeem pending invites BEFORE listing memberships. GET /users/me redeems
  // too, but Settings fetches this route on its own, and the two requests race
  // -- if this one won, a freshly invited admin would open Settings and still
  // see no org until the next refetch. Redeeming here makes the list that
  // answers "which orgs am I in" correct on its own. Idempotent and a single
  // indexed lookup when there is nothing pending (see lib/orgInvites.ts).
  await redeemPendingOrgInvites(c.env.DB, userId, auth.email);

  // pending_join_requests backs My Orgs' NEEDS YOU card ("3 join requests ·
  // AIAA – you're an admin · Review", LOOP-336). Counted for every officer;
  // only admins can act on it (can_review_join_requests), and the client
  // decides whether an editor should see the count at all.
  const { results } = await c.env.DB.prepare(
    `SELECT o.id, o.name, o.profile_picture, o.verified, m.role,
            (SELECT COUNT(*) FROM events e
              WHERE e.host_organization_id = o.id AND ${NOT_DRAFT_CONDITION}) AS event_count,
            (SELECT COUNT(*) FROM org_join_requests r
              WHERE r.org_id = o.id AND r.status = 'pending') AS pending_join_requests
     FROM org_members m
     JOIN organizations o ON o.id = m.org_id
     WHERE m.user_id = ? AND o.deleted_at IS NULL
     ORDER BY o.name ASC`,
  )
    .bind(userId)
    .all();

  // The caller's points and tier in each org running the program (LOOP-369);
  // null for orgs that aren't, which is how "off hides points" reaches My Orgs.
  const points = await userPointsInOrgs(
    c.env.DB,
    userId,
    (results as Record<string, unknown>[]).map((o) => Number(o.id)),
  );

  return c.json({
    organizations: (results as Record<string, unknown>[]).map((o) => ({
      ...o,
      verified: Number(o.verified) === 1,
      points: points.get(Number(o.id))?.points ?? null,
      tier: points.get(Number(o.id))?.tier ?? null,
      pending_join_requests: Number(o.pending_join_requests ?? 0),
      can_review_join_requests: o.role === 'admin',
      // Every officer is a member (LOOP-336, migration 0030), so this is a
      // constant here -- present so /mine, /following and /joined rows share
      // one shape for the Your Orgs badges.
      membership_state: 'member',
    })),
  });
});

// GET /orgs/following -- every org the caller follows (LOOP-331).
//
// The Orgs tab's "Your Orgs" list is two sets: orgs the caller is ON (/mine,
// the management team) and orgs they FOLLOW. Nothing listed the second set --
// /settings/followed-orgs is the notification toggles, not the orgs -- and
// paging /orgs/search for is_following rows would mean walking the whole
// directory to find a handful.
//
// Orgs the caller also belongs to are left in: the client merges the two lists
// and lets membership win, which keeps this route a plain read with no opinion
// about how the tab presents the overlap.
//
// MUST stay above /:orgId, like /mine.
orgRoutes.get('/following', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 404);

  const { results } = await c.env.DB.prepare(
    `SELECT o.id, o.name, o.profile_picture, o.verified, o.category,
            (SELECT COUNT(*) FROM org_followers f2 WHERE f2.org_id = o.id) AS follower_count,
            -- The viewer's membership (LOOP-336), for the MEMBER / Requested
            -- badges. Both are primary-key / indexed probes.
            EXISTS (SELECT 1 FROM org_memberships ms
                     WHERE ms.org_id = o.id AND ms.user_id = f.user_id
                       AND ms.status = 'active') AS is_member,
            EXISTS (SELECT 1 FROM org_join_requests r
                     WHERE r.org_id = o.id AND r.user_id = f.user_id
                       AND r.status = 'pending') AS has_pending_request
       FROM org_followers f
       JOIN organizations o ON o.id = f.org_id
      WHERE f.user_id = ? AND o.deleted_at IS NULL
      ORDER BY o.name COLLATE NOCASE ASC`,
  )
    .bind(userId)
    .all();

  return c.json({
    organizations: (results as Record<string, unknown>[]).map((o) => {
      const { is_member, has_pending_request, ...rest } = o;
      return {
        ...rest,
        verified: Number(o.verified) === 1,
        follower_count: Number(o.follower_count ?? 0),
        membership_state:
          Number(is_member) === 1
            ? 'member'
            : Number(has_pending_request) === 1
              ? 'pending'
              : 'none',
      };
    }),
  });
});

// GET /orgs/joined -- every org the caller is a MEMBER of (LOOP-336).
//
// The third set behind Your Orgs. /mine is the officer team and /following is
// follows; a regular member who doesn't follow the org is in neither, so
// without this their MEMBER orgs would vanish from the tab. Officers appear
// here too (they have membership rows), with `role` set -- the client merges
// the three lists by id. `pending_requests` lists open join requests so the
// tab can show "Requested" on orgs the caller is waiting on.
//
// SELF-SUFFICIENT ROWS (LOOP-380/331). My Orgs' member mode lists every org
// the caller is in, followed or not. A member who never followed (joined from
// an invite link, or added by an admin) has no /following row to borrow the
// subtitle from, so each row here carries what the row renders on its own:
// follower_count, event_count, is_following, plus membership_state and the
// points / tier pair. Without them the client could only show such an org as
// a bare name, or (as it did) drop it.
//
// MUST stay above /:orgId, like /mine.
orgRoutes.get('/joined', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 404);

  const { results } = await c.env.DB.prepare(
    `SELECT o.id, o.name, o.profile_picture, o.verified, o.category,
            ms.source, ms.joined_at, om.role,
            (SELECT COUNT(*) FROM org_memberships x
              WHERE x.org_id = o.id AND x.status = 'active') AS member_count,
            (SELECT COUNT(*) FROM org_followers f2 WHERE f2.org_id = o.id) AS follower_count,
            (SELECT COUNT(*) FROM events e
              WHERE e.host_organization_id = o.id AND ${NOT_DRAFT_CONDITION}) AS event_count,
            EXISTS (SELECT 1 FROM org_followers f
                     WHERE f.org_id = o.id AND f.user_id = ms.user_id) AS is_following
       FROM org_memberships ms
       JOIN organizations o ON o.id = ms.org_id
       LEFT JOIN org_members om ON om.org_id = ms.org_id AND om.user_id = ms.user_id
      WHERE ms.user_id = ? AND ms.status = 'active' AND o.deleted_at IS NULL
      ORDER BY o.name COLLATE NOCASE ASC`,
  )
    .bind(userId)
    .all();

  const { results: pending } = await c.env.DB.prepare(
    `SELECT r.id AS request_id, r.org_id, r.created_at, r.source, o.name, o.profile_picture
       FROM org_join_requests r
       JOIN organizations o ON o.id = r.org_id
      WHERE r.user_id = ? AND r.status = 'pending' AND o.deleted_at IS NULL
      ORDER BY r.created_at DESC`,
  )
    .bind(userId)
    .all();

  // Points and tier per org, null where the program is off (LOOP-369).
  const points = await userPointsInOrgs(
    c.env.DB,
    userId,
    (results as Record<string, unknown>[]).map((o) => Number(o.id)),
  );

  return c.json({
    organizations: (results as Record<string, unknown>[]).map((o) => ({
      ...o,
      verified: Number(o.verified) === 1,
      member_count: Number(o.member_count ?? 0),
      follower_count: Number(o.follower_count ?? 0),
      event_count: Number(o.event_count ?? 0),
      is_following: Number(o.is_following) === 1,
      points: points.get(Number(o.id))?.points ?? null,
      tier: points.get(Number(o.id))?.tier ?? null,
      role: (o.role as string | null) ?? null,
      membership_state: 'member',
    })),
    pending_requests: pending,
  });
});

// ---------------------------------------------------------------------------
// Organization registration — search + claim (LOOP-141), verification tail
// (LOOP-185)
// ---------------------------------------------------------------------------
//
// The whole flow now lives here: find the org, check it is still claimable,
// check the president's email, confirm the code. Generic UT email verification
// is still LOOP-134.
//
// These are registered above /:orgId for the same reason /mine is: Hono
// matches in definition order and "search" / "register" would otherwise be
// read as an org id.

/**
 * Escape a user-typed string for use inside a LIKE pattern.
 *
 * Without this, a query of "100%" matches every org and "a_b" matches "axb" —
 * the two LIKE wildcards are ordinary characters in an org name. Paired with
 * ESCAPE '\' in the query below.
 */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Collapse the claim signals into the state the UI shows.
 *
 * Order matters. `verified` wins outright because only a human approval sets
 * it. Then pending_review, because after a successful /register/confirm BOTH
 * that status and an admin row exist, and "awaiting our team's review" is the
 * more useful thing to tell someone than "already claimed". An admin row on
 * its own still counts: someone who accepted an admin invite controls the org
 * without verification_status ever moving.
 */
function claimStateOf(row: {
  verified: unknown;
  verification_status: unknown;
  admin_count: unknown;
}): OrgClaimState {
  if (Number(row.verified) === 1) return 'claimed';
  if (String(row.verification_status ?? '') === 'pending_review') return 'pending_review';
  if (Number(row.admin_count ?? 0) > 0) return 'claimed';
  // 'rejected' lands here deliberately — see OrgClaimState.
  return 'available';
}

/** One org in a list response, from a row with the orgListColumnsSql columns. */
function toOrgListItem(o: Record<string, unknown>) {
  const claim_state = claimStateOf(
    o as { verified: unknown; verification_status: unknown; admin_count: unknown },
  );
  return {
    id: o.id,
    name: o.name,
    profile_picture: o.profile_picture,
    category: o.category,
    // Returned so org search can preview and, once LOOP-257 lands, match
    // on it. NULL on every row until an admin writes one via PATCH.
    bio: o.bio,
    // All-time, for the Explore card's meta line (LOOP-293). Distinct
    // from trending_score, which only counts the past 7 days.
    follower_count: Number(o.follower_count ?? 0),
    // The 7-day follow count `trending` already ranks by, exposed for the
    // Orgs tab's "+142 this week" chip (LOOP-332). The same number, so the
    // chip can never disagree with the order the cards came back in.
    followers_this_week: Number(o.trending_score ?? 0),
    // Whether the caller follows this org, so a Follow button can start in
    // the right state instead of always reading "Follow".
    is_following: Number(o.is_following) === 1,
    // "Joined <Mon YYYY>" on the Explore card (LOOP-293). This is when
    // Loop first saw the org, not when it was founded -- for scraped orgs
    // that's the scrape that found them. Agreed with Matthew as the
    // honest reading of "joined"; never derived from event dates.
    created_at: o.created_at,
    verified: Number(o.verified) === 1,
    verification_status: o.verification_status,
    claim_state,
    // The client disables Send Email on this; the two register routes
    // below enforce it again, because a disabled button is not a check.
    claimable: claim_state === 'available',
  };
}

/** ?limit= for the org lists: default ORG_SEARCH_LIMIT, 1 to ORG_SEARCH_MAX_LIMIT. */
function orgListLimit(raw: string | undefined): number {
  const n = Number(raw);
  return Number.isFinite(n)
    ? Math.min(Math.max(Math.trunc(n), 1), ORG_SEARCH_MAX_LIMIT)
    : ORG_SEARCH_LIMIT;
}

/** One ORDER BY column, shared between the query's ORDER BY and its keyset WHERE. */
type SortKey = { expr: string; dir: 'ASC' | 'DESC'; field: string };

/**
 * The column list, in priority order, for each ?sort= option (LOOP-264).
 *
 * "Search relevance is a tie-breaker only when otherwise tied" (see the route
 * below) is implemented by splicing the same three columns -- match tier,
 * then name length, then name itself, mirroring the old single-purpose
 * ranking this replaces -- into every sort's chain right after its primary
 * criterion. For `trending`, that block's trailing "name ASC" is already the
 * exact tie-break the spec defines for ties with no search running, so
 * nothing further is added before the final `id`. `id ASC` is the final
 * tie-breaker everywhere, searching or not, because it is the only column
 * guaranteed unique.
 *
 * `az` is the one exception, and it is deliberate (LOOP-293). Names are
 * effectively unique, so "relevance only when the name ties" meant relevance
 * never applied at all: typing "Rowing" put "Longhorn Rowing Society" above
 * the org actually called Rowing. Explore searches with sort=az, so for az the
 * match tier comes FIRST and alphabetical orders within each tier -- exact
 * match, then prefix matches A-Z, then contains-matches A-Z.
 *
 * `newest` reads created_at, not updated_at. Every event scrape (ingest.ts
 * upsertOrganizations) and the daily directory scrape bump updated_at on every
 * org they touch, so "most recently updated" was really "most recently
 * scraped" and the New Orgs chip would have shown a near-random slice of the
 * directory. created_at is set once, when Loop first sees the org.
 */
function sortKeysFor(sort: OrgSortOption, searching: boolean): SortKey[] {
  const id: SortKey = { expr: 'id', dir: 'ASC', field: 'id' };
  const name: SortKey = { expr: 'name COLLATE NOCASE', dir: 'ASC', field: 'name' };
  const relevance: SortKey[] = [
    { expr: 'search_tier', dir: 'ASC', field: 'search_tier' },
    { expr: 'name_length', dir: 'ASC', field: 'name_length' },
    name,
  ];

  if (sort === 'newest') {
    const createdAt: SortKey = { expr: 'created_at', dir: 'DESC', field: 'created_at' };
    return searching ? [createdAt, ...relevance, id] : [createdAt, id];
  }
  if (sort === 'az') {
    return searching ? [relevance[0], name, id] : [name, id];
  }
  const trending: SortKey = { expr: 'trending_score', dir: 'DESC', field: 'trending_score' };
  return searching ? [trending, ...relevance, id] : [trending, name, id];
}

/**
 * Standard multi-column keyset predicate: "strictly after the cursor row in
 * this exact column order." Built as an OR of AND-chains (equal on every
 * earlier column, strictly past on this one) rather than a SQLite row-value
 * comparison, so the shape stays obvious without relying on that syntax.
 */
function buildKeysetCondition(
  keys: SortKey[],
  cursorValues: (string | number)[],
): { sql: string; binds: unknown[] } {
  const orClauses: string[] = [];
  const binds: unknown[] = [];
  for (let i = 0; i < keys.length; i++) {
    const andParts: string[] = [];
    for (let j = 0; j < i; j++) andParts.push(`${keys[j].expr} = ?`);
    andParts.push(`${keys[i].expr} ${keys[i].dir === 'ASC' ? '>' : '<'} ?`);
    orClauses.push(`(${andParts.join(' AND ')})`);
    binds.push(...cursorValues.slice(0, i + 1));
  }
  return { sql: orClauses.join(' OR '), binds };
}

interface OrgSearchCursor {
  sort: OrgSortOption;
  hasQuery: boolean;
  k: (string | number)[];
}

// GET /orgs/category-counts -- how many orgs are filed under each category,
// for the "12 orgs" line on the Orgs tab's Browse by Category tiles.
//
// Its own endpoint rather than a total on /orgs/search: search is keyset-paged
// and never counts, and the tiles would otherwise have to walk every page of
// every category on each visit. One GROUP BY over `organizations` is cheap.
//
// Counts the same set the tile opens: a tile taps through to
// /orgs/search?category=X with no other filter, so this applies none either.
// Every category is present, zero included, so the client never has to tell
// "no orgs" from "field missing". Rows whose category is NULL or a legacy
// value outside ORG_CATEGORIES are ignored -- no tile could show them.
//
// GET /orgs/mine/dues -- the caller's UNPAID dues, across every org they are
// a member of (LOOP-340). My Orgs' NEEDS YOU row: "AIAA dues – $20 · Due Fri
// – covers Fall semester · Pay".
//
// A member owes when their org has a current org_dues row and no
// org_dues_payments row exists for them in that period. Marked paid by an
// officer -> the row is gone from here, which is the whole member-side flow:
// Loop never sees the money (shared/orgDues.ts). Officers are members too
// (migration 0030), so a treasurer who has not paid their own dues sees the
// row like anyone else.
//
// Soonest due first, undated last, then by org name. MUST stay above /:orgId.
orgRoutes.get('/mine/dues', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);
  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 404);

  const { results } = await c.env.DB.prepare(
    `SELECT d.id, d.org_id, d.amount_cents, d.label, d.due_date, d.payment_url,
            o.name AS org_name, o.profile_picture AS org_profile_picture
       FROM org_memberships ms
       JOIN org_dues d      ON d.org_id = ms.org_id
       JOIN organizations o ON o.id = ms.org_id
      WHERE ms.user_id = ? AND ms.status = 'active' AND o.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM org_dues_payments p
                         WHERE p.dues_id = d.id AND p.user_id = ms.user_id)
      ORDER BY d.due_date IS NULL, d.due_date ASC, o.name COLLATE NOCASE ASC`,
  )
    .bind(userId)
    .all();

  return c.json({
    dues: (results as Record<string, unknown>[]).map((r) => ({
      ...presentDues(r),
      org: {
        id: Number(r.org_id),
        name: String(r.org_name ?? ''),
        profile_picture: (r.org_profile_picture as string | null) ?? null,
      },
    })),
  });
});

// MUST stay above /:orgId (see above).
orgRoutes.get('/category-counts', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const { results } = await c.env.DB.prepare(
    `SELECT category, COUNT(*) AS n
       FROM organizations o
      WHERE category IN (${ORG_CATEGORIES.map(() => '?').join(', ')})
        AND deleted_at IS NULL
        AND ${orgIsActiveSql('o')}
      GROUP BY category`,
  )
    .bind(...ORG_CATEGORIES)
    .all<{ category: string; n: number }>();

  const counts = Object.fromEntries(ORG_CATEGORIES.map((cat) => [cat, 0])) as Record<
    OrgCategory,
    number
  >;
  for (const row of results ?? []) {
    if (isOrgCategory(row.category)) counts[row.category] = Number(row.n);
  }
  return c.json({ counts });
});

// GET /orgs/search -- the org directory (LOOP-141 "Find your organization",
// grown by LOOP-264 into the browsable list behind Explore's Orgs toggle).
//
// MUST stay above /:orgId (see above).
//
// Browsing leaves out orgs that have been quiet for a year; a keyword search
// finds every org. See lib/orgActivity.ts.
//
// Query params, all optional:
//   q                  keyword search on org name. OMITTED means "no search"
//                      -- filters and sort still apply to the whole
//                      directory. Present but shorter than
//                      ORG_SEARCH_MIN_QUERY (including blank) returns [].
//   verified           'true' -- only verified orgs.
//   category           one of ORG_CATEGORIES; repeatable
//                      (?category=A&category=B) or comma-separated.
//   hasUpcomingEvents  'true' -- only orgs with a future, active event.
//   sort               trending (default) | newest | az
//   cursor             opaque; pass back a previous response's nextCursor.
//   limit              page size, default ORG_SEARCH_LIMIT, max ORG_SEARCH_MAX_LIMIT.
orgRoutes.get('/search', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  // For `is_following` on each row (Home's "Orgs For You" Follow toggle). A
  // token whose user row is gone gets false everywhere rather than a 404:
  // search never depended on the user row before, and shouldn't start now.
  const viewerId = (await getUserId(c.env.DB, auth.email)) ?? 0;

  const rawSort = c.req.query('sort') ?? ORG_SEARCH_DEFAULT_SORT;
  if (!isOrgSort(rawSort)) return c.json({ error: 'INVALID_SORT', valid: ORG_SORT_OPTIONS }, 400);
  const sort: OrgSortOption = rawSort;

  const rawQ = c.req.query('q');
  const q = (rawQ ?? '').trim();
  const searching = q.length >= ORG_SEARCH_MIN_QUERY;

  // Browse mode is an OMITTED ?q=, never an empty one. A `q` that is present
  // but blank or below the minimum is a search field someone is still typing
  // into -- the registration form's on first paint -- and returns nothing,
  // exactly as before LOOP-264. Only leaving the parameter off entirely (what
  // Explore's Orgs list sends) asks for the directory, so the two callers
  // can't drift into each other's behaviour by accident.
  if (rawQ !== undefined && !searching) {
    return c.json({ query: q, sort, organizations: [], nextCursor: null });
  }

  const limit = orgListLimit(c.req.query('limit'));

  const isTruthyFlag = (v: string | undefined) => v === 'true' || v === '1';
  const verifiedOnly = isTruthyFlag(c.req.query('verified'));
  const hasUpcomingEvents = isTruthyFlag(c.req.query('hasUpcomingEvents'));

  const rawCategories = [
    ...new Set(
      (c.req.queries('category') ?? [])
        .flatMap((v) => v.split(','))
        .map((v) => v.trim())
        .filter((v) => v.length > 0),
    ),
  ];
  if (rawCategories.some((v) => !isOrgCategory(v))) {
    return c.json({ error: 'INVALID_CATEGORY', valid: ORG_CATEGORIES }, 400);
  }

  const keys = sortKeysFor(sort, searching);

  const rawCursor = c.req.query('cursor');
  let cursorValues: (string | number)[] | null = null;
  if (rawCursor) {
    const decoded = decodeCursor<OrgSearchCursor>(rawCursor);
    // The cursor pins a position in ONE sort's column order; a mismatched
    // sort or search state would compare values that mean different things
    // column-for-column, so treat it as invalid rather than silently reusing it.
    if (
      !decoded ||
      decoded.sort !== sort ||
      decoded.hasQuery !== searching ||
      !Array.isArray(decoded.k) ||
      decoded.k.length !== keys.length
    ) {
      return c.json({ error: 'INVALID_CURSOR' }, 400);
    }
    cursorValues = decoded.k;
  }

  // lower() on both sides rather than relying on LIKE's default ASCII
  // case-folding, so the exact-match and prefix comparisons agree with the
  // WHERE clause that decides eligibility in the first place.
  const selectExtra: string[] = [];
  const selectBinds: unknown[] = [];
  const whereParts: string[] = ['o.deleted_at IS NULL'];
  const whereBinds: unknown[] = [];
  if (searching) {
    const lowered = q.toLowerCase();
    const needle = escapeLike(lowered);
    selectExtra.push(
      `, CASE
           WHEN lower(o.name) = ?               THEN 0
           WHEN lower(o.name) LIKE ? ESCAPE '\\' THEN 1
           ELSE 2
         END AS search_tier,
         length(o.name) AS name_length`,
    );
    selectBinds.push(lowered, `${needle}%`);
    whereParts.push(`lower(o.name) LIKE ? ESCAPE '\\'`);
    whereBinds.push(`%${needle}%`);
  }
  if (!searching) whereParts.push(orgIsActiveSql('o'));
  if (verifiedOnly) whereParts.push('o.verified = 1');
  if (rawCategories.length > 0) {
    whereParts.push(`o.category IN (${rawCategories.map(() => '?').join(', ')})`);
    whereBinds.push(...rawCategories);
  }
  if (hasUpcomingEvents) {
    whereParts.push(
      `EXISTS (SELECT 1 FROM events e
                WHERE e.host_organization_id = o.id
                  AND e.status = 'active'
                  AND ${EVENT_IN_FEEDS}
                  AND e.start_datetime > ${SQL_NOW_ISO})`,
    );
  }

  const keyset = cursorValues ? buildKeysetCondition(keys, cursorValues) : null;

  // A CTE so the computed columns (trending_score, and search_tier/name_length
  // when searching) are named once and can be reused in both ORDER BY and the
  // keyset WHERE below, instead of repeating the subqueries in three places.
  const { results } = await c.env.DB.prepare(
    `WITH scored AS (
       SELECT ${orgListColumnsSql('o')},
              -- Primary-key lookup on (org_id, user_id), so one cheap probe per row.
              EXISTS (SELECT 1 FROM org_followers f
                       WHERE f.org_id = o.id AND f.user_id = ?) AS is_following
              ${selectExtra.join('')}
         FROM organizations o
         WHERE ${whereParts.join(' AND ')}
     )
     SELECT * FROM scored
     ${keyset ? `WHERE ${keyset.sql}` : ''}
     ORDER BY ${keys.map((k) => `${k.expr} ${k.dir}`).join(', ')}
     LIMIT ?`,
  )
    // viewerId first: its placeholder (is_following) comes before selectExtra's.
    .bind(viewerId, ...selectBinds, ...whereBinds, ...(keyset ? keyset.binds : []), limit + 1)
    .all();

  // Fetching one extra row is the standard way to know whether a next page
  // exists without a separate COUNT(*) query.
  const rows = results as Record<string, unknown>[];
  const page = rows.slice(0, limit);
  const nextCursor =
    rows.length > limit
      ? encodeCursor({
          sort,
          hasQuery: searching,
          k: keys.map((k) => page[page.length - 1][k.field] as string | number),
        } satisfies OrgSearchCursor)
      : null;

  return c.json({
    query: q,
    sort,
    organizations: page.map(toOrgListItem),
    nextCursor,
  });
});

// GET /orgs/recommended -- orgs this user might want to follow (LOOP-349).
//
// MUST stay above /:orgId (see above).
//
// Ranked by interest match, followers and verification (lib/scoring.ts). Leaves
// out deleted and quiet orgs, and any the caller follows or belongs to. A
// caller with no interests saved gets the most followed orgs instead.
//
//   limit   default ORG_SEARCH_LIMIT, max ORG_SEARCH_MAX_LIMIT.
//
// Same org fields as /orgs/search, so a list can switch between the two. Not
// paged: it is a short suggestion list, and /orgs/search is the directory.
orgRoutes.get('/recommended', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  // 0 matches nobody, as in /search.
  const viewerId = (await getUserId(c.env.DB, auth.email)) ?? 0;
  const rows = await recommendOrgs(c.env.DB, viewerId, orgListLimit(c.req.query('limit')));
  return c.json({
    // Followed orgs are never in here, so is_following is always false.
    organizations: rows.map((row) => toOrgListItem({ ...row, is_following: 0 })),
  });
});

/**
 * Refuse a claim on an org somebody else already holds.
 *
 * Returns null when `userId` may proceed. The caller's own admin row is an
 * explicit early exit rather than something the state machine has to reason
 * about: an admin who re-enters the flow on an org they already run is not
 * being blocked by a stranger, and telling them "already claimed" about their
 * own org would be nonsense.
 */
async function claimBlockedFor(
  db: Env['DB'],
  orgId: number,
  userId: number,
): Promise<{ error: string; message: string } | null> {
  const row = await db
    .prepare(
      `SELECT o.verified, o.verification_status,
              (SELECT COUNT(*) FROM org_members m
                WHERE m.org_id = o.id AND m.role = 'admin') AS admin_count,
              (SELECT COUNT(*) FROM org_members m
                WHERE m.org_id = o.id AND m.role = 'admin' AND m.user_id = ?) AS mine
         FROM organizations o
        WHERE o.id = ?`,
    )
    .bind(userId, orgId)
    .first();

  // A missing org is the caller's ORG_NOT_FOUND to report, not this helper's.
  if (!row) return null;
  if (Number(row.mine ?? 0) > 0) return null;

  const state = claimStateOf(
    row as { verified: unknown; verification_status: unknown; admin_count: unknown },
  );

  if (state === 'pending_review') {
    return {
      error: 'ORG_PENDING_REVIEW',
      message: 'This organization is already awaiting verification by our team.',
    };
  }
  if (state === 'claimed') {
    return {
      error: 'ORG_ALREADY_CLAIMED',
      message: 'This organization has already been claimed. Ask an admin to invite you.',
    };
  }
  return null;
}

/**
 * A 4-digit code, as the Figma frame specifies.
 *
 * Deliberately reuses the existing verification_codes table (2FA) rather than
 * adding a parallel one: it already has hashing, expiry, attempt counting and
 * resend throttling. The key is namespaced so an org verification can't be
 * satisfied by a login code the user requested seconds earlier, and vice versa.
 */
function orgVerificationKey(orgId: number, email: string): string {
  return `org:${orgId}:${email.toLowerCase()}`;
}

async function hashCode(code: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// POST /orgs/register/verify-president
//
// Body: { org_id, email }. Validates the email against the org's president on
// file and issues a code.
orgRoutes.post('/register/verify-president', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 404);

  const body = await c.req.json().catch(() => null);
  const orgId = body && Number.isFinite(Number(body.org_id)) ? Number(body.org_id) : null;
  const email = body && typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';

  if (orgId === null) return c.json({ error: 'INVALID_ORG_ID' }, 400);

  // Build step 4: an empty or non-UT address never reaches the mismatch check.
  //
  // This was a local regex allowing any *.utexas.edu subdomain, which was
  // looser than the sign-in gate. Both now use the same allow-list (LOOP-255)
  // so an address that cannot sign in also cannot claim an org.
  if (!isAllowedUTEmail(email)) {
    return c.json({ error: 'INVALID_UT_EMAIL', message: UT_EMAIL_ERROR }, 400);
  }

  const org = await c.env.DB.prepare(
    'SELECT id, name, president_email FROM organizations WHERE id = ? AND deleted_at IS NULL',
  )
    .bind(orgId)
    .first();
  if (!org) return c.json({ error: 'ORG_NOT_FOUND' }, 404);

  // LOOP-141: an org somebody already holds is not claimable, and the check
  // belongs here rather than only on the search response — the client picks
  // from a list that may be seconds stale, and a disabled button is not a
  // check. Runs before the president lookup so we never email a code for a
  // claim that cannot complete.
  const blocked = await claimBlockedFor(c.env.DB, orgId, userId);
  if (blocked) return c.json(blocked, 409);

  const onFile = typeof org.president_email === 'string' ? org.president_email.toLowerCase() : null;

  // LOOP-243 splits what used to be one error. Both still refuse the claim —
  // approving an unverifiable one is the worse failure — but they are not the
  // same problem and the screen cannot tell them apart from prose.
  //
  // No email on file at all: nothing the claimant types could ever match, so
  // saying "does not match" sends them off to re-check an address that was
  // never the issue. Point them at HornsLink instead.
  if (!onFile) {
    return c.json(
      {
        error: ORG_EMAIL_NOT_ON_FILE,
        message:
          "We couldn't find a contact email on this organization's HornsLink page. Add one there, then try again.",
      },
      422,
    );
  }

  // We hold one and it is not theirs. Deliberately does NOT echo the stored
  // address back: it would turn this endpoint into a lookup for any org's
  // contact email, and the claimant can read it off HornsLink themselves.
  if (onFile !== email) {
    return c.json(
      {
        error: ORG_EMAIL_MISMATCH,
        message:
          "This doesn't match the contact email on your organization's HornsLink page. If it's out of date, update it on HornsLink and try again.",
      },
      422,
    );
  }

  const code = generateCode(4);
  const key = orgVerificationKey(orgId, email);
  const expiresAt = Date.now() + 10 * 60 * 1000;

  // What the row looked like before, so a failed send can put it back. Same
  // reasoning as issueVerificationCode in auth.worker.ts: the row IS the
  // cooldown, and leaving one behind for a code nobody received locks the
  // president out of retrying for a minute over someone else's outage.
  const previous = await c.env.DB.prepare(
    `SELECT code_hash, expires_at, verified, used_at, attempts, last_sent_at
     FROM verification_codes WHERE email = ?`,
  )
    .bind(key)
    .first<{
      code_hash: string;
      expires_at: number;
      verified: number;
      used_at: number | null;
      attempts: number;
      last_sent_at: number;
    }>();

  await c.env.DB.prepare(
    `INSERT INTO verification_codes (email, code_hash, expires_at, verified, attempts, last_sent_at)
     VALUES (?, ?, ?, 0, 0, ?)
     ON CONFLICT(email) DO UPDATE SET
       code_hash    = excluded.code_hash,
       expires_at   = excluded.expires_at,
       verified     = 0,
       used_at      = NULL,
       attempts     = 0,
       last_sent_at = excluded.last_sent_at`,
  )
    .bind(key, await hashCode(code), expiresAt, Date.now())
    .run();

  // Actually send it (LOOP-245). This used to log the code under
  // RESEND_DEV_MODE and do nothing at all otherwise — so in production the
  // code was hashed into the database and then simply lost. No organization
  // could ever complete a claim, regardless of what the scrapers collected.
  try {
    await sendEmail(
      c.env,
      orgVerificationEmail(email, org.name as string, code, c.env.EMAIL_FROM || DEFAULT_EMAIL_FROM),
    );
  } catch (err) {
    try {
      if (previous) {
        await c.env.DB.prepare(
          `UPDATE verification_codes
           SET code_hash = ?, expires_at = ?, verified = ?, used_at = ?, attempts = ?, last_sent_at = ?
           WHERE email = ?`,
        )
          .bind(
            previous.code_hash,
            previous.expires_at,
            previous.verified,
            previous.used_at,
            previous.attempts,
            previous.last_sent_at,
            key,
          )
          .run();
      } else {
        await c.env.DB.prepare('DELETE FROM verification_codes WHERE email = ?').bind(key).run();
      }
    } catch (rollbackErr) {
      console.error('Failed to roll back org verification code for', key, rollbackErr);
    }

    console.error('Could not send org verification code to', email, err);
    return c.json(
      {
        error: 'SEND_FAILED',
        message: "We couldn't send the verification code right now. Please try again.",
      },
      502,
    );
  }

  return c.json({ sent: true, org_name: org.name });
});

// POST /orgs/register/confirm
//
// Body: { org_id, code, category? }. On success the caller becomes an admin of
// the org and the org is flagged as awaiting review.
//
// `category` (LOOP-141) is collected on the FIRST screen but only written
// here, once the code proves the submitter is the president. Writing it at
// verify-president time would let anyone who knows a president's address
// relabel a public org without ever holding a code.
orgRoutes.post('/register/confirm', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 404);

  const body = await c.req.json().catch(() => null);
  const orgId = body && Number.isFinite(Number(body.org_id)) ? Number(body.org_id) : null;
  const code = body && typeof body.code === 'string' ? body.code.trim() : '';
  const category = body && typeof body.category === 'string' ? body.category.trim() : '';

  if (orgId === null) return c.json({ error: 'INVALID_ORG_ID' }, 400);
  if (!/^\d{4}$/.test(code)) return c.json({ error: 'INVALID_CODE' }, 400);
  // Omitted is fine (the column is nullable); a value we don't recognise is
  // not, because it would be persisted and then rendered back as a label.
  if (category && !isOrgCategory(category)) return c.json({ error: 'INVALID_CATEGORY' }, 400);

  const org = await c.env.DB.prepare(
    'SELECT president_email FROM organizations WHERE id = ? AND deleted_at IS NULL',
  )
    .bind(orgId)
    .first();
  if (!org || typeof org.president_email !== 'string') {
    return c.json({ error: 'ORG_NOT_FOUND' }, 404);
  }

  const blocked = await claimBlockedFor(c.env.DB, orgId, userId);
  if (blocked) return c.json(blocked, 409);

  const key = orgVerificationKey(orgId, org.president_email.toLowerCase());
  const row = await c.env.DB.prepare('SELECT * FROM verification_codes WHERE email = ?')
    .bind(key)
    .first();

  if (!row) return c.json({ error: 'NO_PENDING_VERIFICATION' }, 400);
  if (Number(row.expires_at) < Date.now()) return c.json({ error: 'CODE_EXPIRED' }, 400);
  if (Number(row.attempts) >= 5) return c.json({ error: 'TOO_MANY_ATTEMPTS' }, 429);

  if (row.code_hash !== (await hashCode(code))) {
    await c.env.DB.prepare('UPDATE verification_codes SET attempts = attempts + 1 WHERE email = ?')
      .bind(key)
      .run();
    return c.json(
      { error: 'INVALID_CODE', message: 'That code isn’t right. Check it and try again.' },
      422,
    );
  }

  await c.env.DB.prepare('UPDATE verification_codes SET verified = 1, used_at = ? WHERE email = ?')
    .bind(Date.now(), key)
    .run();

  // The claimant becomes an admin so they can manage the org immediately --
  // and a member (LOOP-336), in the same batch, since every officer is one.
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin')
       ON CONFLICT(org_id, user_id) DO UPDATE SET role = 'admin'`,
    ).bind(orgId, userId),
    officerMembershipStatement(c.env.DB, orgId, userId),
  ]);

  // LOOP-242: verified = 1 here, rather than parking the org in pending_review
  // for a human.
  //
  // This used to read "`verified` stays 0 until a human approves". Nothing
  // ever approved: there is no admin route and no admin UI, so `verified` had
  // zero writes anywhere in the codebase and the LOOP-140 badge was
  // unreachable by any path. The review step was aspirational, not real.
  //
  // Auto-approving is also the honest reading of what just happened. The code
  // was mailed to the address HornsLink publishes as this org's contact and
  // the claimant read it back. A human reviewer would have no second source to
  // check that against — they would be re-approving the same one fact.
  //
  // pending_review survives for the tail this cannot cover: orgs with no
  // contact email on HornsLink, which need evidence a person has to weigh
  // (LOOP-246). claimStateOf still handles it.
  //
  // COALESCE on category, not a plain assignment: a claimant who skipped the
  // dropdown must not blank a category the org already has.
  await c.env.DB.prepare(
    `UPDATE organizations
        SET verified            = 1,
            verification_status = 'verified',
            category            = COALESCE(?, category),
            updated_at          = datetime('now')
      WHERE id = ?`,
  )
    .bind(category || null, orgId)
    .run();

  return c.json({ verified: true, status: 'verified', category: category || null });
});

// POST /orgs/:orgId/refresh — re-read one org's contact email from HornsLink.
//
// The escape hatch for both failures above. A claimant who just added or
// corrected the contact email on their HornsLink page would otherwise have to
// wait for the nightly directory cron before the claim could succeed; this
// re-reads that one org's page immediately.
//
// Declared in the registration block with the other claim routes rather than
// down with the console routes, because it belongs to this flow. It is more
// specific than /:orgId so Hono's definition-order matching is satisfied
// either way.
orgRoutes.post('/:orgId/refresh', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const orgId = Number(c.req.param('orgId'));
  if (!Number.isFinite(orgId)) return c.json({ error: 'INVALID_ORG_ID' }, 400);

  const org = await c.env.DB.prepare('SELECT id, updated_at FROM organizations WHERE id = ?')
    .bind(orgId)
    .first();
  if (!org) return c.json({ error: 'ORG_NOT_FOUND' }, 404);

  // Server-side throttle. Every call reaches out to Campus Labs, so without a
  // floor this endpoint is a proxy for hammering them from our Worker — and a
  // disabled button on the client is not a rate limit.
  //
  // updated_at is the clock rather than a new table: every write path in the
  // scraper and here touches it, so it already means "when did we last do
  // something to this org". Cheap, and one less migration.
  // SQLite's datetime('now') is "YYYY-MM-DD HH:MM:SS" in UTC — a space, not a
  // T, and no zone marker. Both have to be patched in or Date.parse reads it
  // as local time and the throttle drifts by the UTC offset.
  const lastTouched =
    typeof org.updated_at === 'string' ? Date.parse(`${org.updated_at.replace(' ', 'T')}Z`) : NaN;
  if (Number.isFinite(lastTouched) && Date.now() - lastTouched < ORG_REFRESH_MIN_INTERVAL_MS) {
    return c.json(
      {
        error: 'REFRESH_TOO_SOON',
        message: 'Give HornsLink a moment to catch up, then try again.',
        retry_after_ms: ORG_REFRESH_MIN_INTERVAL_MS - (Date.now() - lastTouched),
      },
      429,
    );
  }

  const outcome = await refreshOrgContactEmail(c.env.DB, orgId);

  // Deliberately reports "no email found" as a 200 with found:false rather
  // than an error. Nothing went wrong — we looked and HornsLink still has
  // nothing there, which is a normal answer the screen needs to render as
  // "still nothing, here's what to do" rather than as a failure.
  return c.json({
    found: outcome.found,
    changed: outcome.changed,
    reason: outcome.reason ?? null,
  });
});

// GET /orgs/:orgId -- console header: identity, role, follower counts, tiles.
orgRoutes.get('/:orgId', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);

  const org = await c.env.DB.prepare(
    'SELECT id, name, slug, profile_picture, verified, bio FROM organizations WHERE id = ?',
  )
    .bind(member.orgId)
    .first();

  if (!org) return c.json({ error: 'ORG_NOT_FOUND' }, 404);

  // Stat tiles are lifetime sums across the org's events. Reading the
  // denormalized counters keeps this one cheap query instead of three joins
  // over event_views / event_rsvps / saved_events.
  const totals = await c.env.DB.prepare(
    `SELECT
       COALESCE(SUM(view_count), 0) AS views,
       COALESCE(SUM(rsvp_count), 0) AS going,
       COALESCE(SUM(save_count), 0) AS saved,
       COUNT(*)                     AS event_count
     FROM events e
     -- Published events only (LOOP-360): the header's event count is what the
     -- org has put out, and a draft has no views or RSVPs to add anyway.
     WHERE e.host_organization_id = ? AND ${NOT_DRAFT_CONDITION}`,
  )
    .bind(member.orgId)
    .first();

  const followers = await c.env.DB.prepare(
    'SELECT COUNT(*) AS c FROM org_followers WHERE org_id = ?',
  )
    .bind(member.orgId)
    .first();

  const following = await c.env.DB.prepare('SELECT COUNT(*) AS c FROM org_follows WHERE org_id = ?')
    .bind(member.orgId)
    .first();

  return c.json({
    org: {
      ...org,
      verified: Number(org.verified) === 1,
      follower_count: (followers?.c as number) ?? 0,
      following_count: (following?.c as number) ?? 0,
      event_count: (totals?.event_count as number) ?? 0,
    },
    role: member.role,
    stats: {
      views: (totals?.views as number) ?? 0,
      going: (totals?.going as number) ?? 0,
      saved: (totals?.saved as number) ?? 0,
    },
  });
});

// PATCH /orgs/:orgId -- edit the org's own profile fields (LOOP-261).
//
// `organizations.bio` arrived with migration 0016 for the public org profile,
// and until now nothing anywhere wrote it: not registration, not the console,
// not the scraper. Every row was NULL in production, so the read side that
// LOOP-180 shipped had nothing to render. This is the write side.
//
// ADMIN ONLY, deliberately, and NOT the admin-or-editor gate that guards
// PATCH /events/:id. schema.sql draws the line at "an editor can post/manage
// events, cannot manage people", and the org's own public description is not
// an event -- it sits with the notification settings and the member roster,
// both of which are admin-only here. An editor posting an event is acting
// within their remit; an editor rewriting how the org describes itself is not.
//
// Partial by contract, like PATCH /events/:id: a key the caller omits is never
// written. `bio: null` or "" clears it, which is why the presence check is on
// the key rather than on truthiness.
//
// Body:
//   bio  string|null, <=150 after normalizeBio (shared/bio.ts)
//
// Responses:
//   200 { org: { id, bio } }
//   400 { error: 'INVALID_BODY' | 'INVALID_ORG_ID' }
//   400 { error: 'VALIDATION_ERROR', fields: { bio } }
//   401 { error: 'UNAUTHORIZED' }
//   403 { error: 'NOT_A_MEMBER' | 'FORBIDDEN' }
//   404 { error: 'USER_NOT_FOUND' | 'ORG_NOT_FOUND' }
orgRoutes.patch('/:orgId', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const suspended = await refuseIfSuspended(c, member.userId);
  if (suspended) return suspended;

  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: 'INVALID_BODY' }, 400);

  if (!Object.prototype.hasOwnProperty.call(body, 'bio')) {
    return c.json({ error: 'INVALID_BODY' }, 400);
  }

  const rawBio = (body as { bio: unknown }).bio;
  if (rawBio !== null && typeof rawBio !== 'string') {
    return c.json({ error: 'VALIDATION_ERROR', fields: { bio: 'Must be a string or null' } }, 400);
  }

  // Normalize BEFORE measuring. The cap is on what gets stored, and
  // normalizeBio strips trailing spaces and collapses blank-line runs -- so a
  // bio that is only over the limit because of trailing whitespace should be
  // accepted and tidied, not rejected.
  const bio = normalizeBio(rawBio);
  if (bio !== null && bio.length > MAX_BIO) {
    return c.json(
      { error: 'VALIDATION_ERROR', fields: { bio: `Must be ${MAX_BIO} characters or fewer` } },
      400,
    );
  }

  // An org's tags come partly from its bio, so a changed bio queues it for the
  // daily tagging run (LOOP-348). Not tagged here: that is an LLM call, and an
  // officer pressing Save shouldn't wait on it. SQLite evaluates the CASE
  // against the old bio, so saving without edits doesn't re-queue the org.
  const result = await c.env.DB.prepare(
    `UPDATE organizations
        SET bio = ?,
            tags_stale = CASE WHEN bio IS NOT ? THEN 1 ELSE tags_stale END
      WHERE id = ?`,
  )
    .bind(bio, bio, member.orgId)
    .run();

  if ((result.meta as { changes?: number }).changes === 0) {
    return c.json({ error: 'ORG_NOT_FOUND' }, 404);
  }

  return c.json({ org: { id: member.orgId, bio } });
});

// DELETE /orgs/:orgId -- an admin removes their org. Body: { confirm_name }.
//
// Hides it rather than erasing it, see lib/orgDeletion.ts. The name has to be
// typed, and is checked here as well as in the app, because this is the one
// console action that takes everyone else's work with it.
orgRoutes.delete('/:orgId', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const body = (await c.req.json().catch(() => null)) as { confirm_name?: unknown } | null;
  const typed = typeof body?.confirm_name === 'string' ? body.confirm_name : '';
  const org = await c.env.DB.prepare('SELECT name FROM organizations WHERE id = ?')
    .bind(member.orgId)
    .first<{ name: string }>();
  if (!org) return c.json({ error: 'ORG_NOT_FOUND' }, 404);
  if (!orgNameMatches(typed, org.name)) {
    return c.json(
      { error: 'NAME_MISMATCH', message: "That doesn't match the organization's name." },
      400,
    );
  }

  await deleteOrg(c.env.DB, member.orgId, member.userId);
  return c.json({ deleted: true });
});

// GET /orgs/:orgId/members -- Members tab: "Team (N)" + rows with role badges.
orgRoutes.get('/:orgId/members', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);

  // year_classification + one major back the row subtitle the Figma draws
  // ("Junior · Aerospace Engineering"). Both are nullable — a member who
  // skipped those onboarding steps has neither — so the client falls back to
  // the email, which is what it showed before this select grew.
  //
  // The major is a correlated subquery rather than a JOIN because user_majors
  // is one-to-many: joining would multiply the member rows and turn "Team (4)"
  // into "Team (7)" for anyone with three majors. Only the first is displayed,
  // so only the first is fetched.
  //
  // event_count / post_count are the Officers card's "N events · N posts"
  // (Figma 10463:40486): what this person has put out FOR THIS ORG. Events
  // are the org's rows they created (events.created_by_user_id, set by
  // POST /events/create), published only -- a draft hasn't gone out and a
  // cancelled event didn't happen. Archived (cleaned-up past) events still
  // count: they made them. Posts are the org's published posts they authored
  // (a scheduled one hasn't gone out yet either). Both are correlated
  // subqueries for the same reason as the major: a JOIN would multiply rows.
  const { results: members } = await c.env.DB.prepare(
    `SELECT u.id, u.first_name, u.last_name, u.email, u.avatar, u.year_classification,
            (SELECT major FROM user_majors WHERE user_id = u.id ORDER BY id ASC LIMIT 1) AS major,
            m.role, m.title, m.created_at,
            (SELECT COUNT(*) FROM events e
              WHERE e.host_organization_id = m.org_id AND e.created_by_user_id = u.id
                AND ${NOT_DRAFT_CONDITION} AND COALESCE(e.status, 'active') <> 'cancelled')
              AS event_count,
            (SELECT COUNT(*) FROM org_posts p
              WHERE p.org_id = m.org_id AND p.author_user_id = u.id
                AND p.published_at IS NOT NULL) AS post_count
     FROM org_members m
     JOIN users u ON u.id = m.user_id
     WHERE m.org_id = ?
     -- Admins first, then alphabetical, so the list doesn't reshuffle as
     -- people join.
     ORDER BY CASE m.role WHEN 'admin' THEN 0 ELSE 1 END, u.first_name ASC, u.last_name ASC`,
  )
    .bind(member.orgId)
    .all();

  const { results: invites } = await c.env.DB.prepare(
    `SELECT id, email, role, created_at, expires_at
     FROM org_invites
     WHERE org_id = ? AND status = 'pending' AND expires_at > datetime('now')
     ORDER BY created_at DESC`,
  )
    .bind(member.orgId)
    .all();

  return c.json({
    members,
    pending_invites: invites,
    role: member.role,
    // The client hides Invite / role-swap / remove for editors, but the
    // server is the one that enforces it.
    can_manage: member.role === 'admin',
  });
});

// POST /orgs/:orgId/members { user_id, role: 'admin' | 'editor' } -- promote
// a regular member straight onto the officer team (LOOP-378, People > Members
// row menu "Make officer").
//
// Admin only, like every people write. The target must ALREADY be an active
// member (org_memberships): this is a promotion, not a way to put a stranger
// in the console -- anyone else still goes through the email invite
// (POST /:orgId/invites), which is unchanged and is the only path for someone
// who isn't in the org or has no account yet. Their membership row is left as
// it is (source / joined_at keep saying how and when they joined), which also
// keeps "officers are members" true without officerMembershipStatement.
//
// ONE BATCH: the officer row and the org_role_change notification land
// together. Both statements re-check their precondition in SQL, so a member
// who left between the read and the batch gets no officer row and no
// notification (409 PROMOTE_FAILED), and a double tap can't add a second row
// (the PK) or announce a promotion that already happened (the pre-check 409).
//
// Responses:
//   201 { user_id, role }
//   400 INVALID_USER_ID | INVALID_ROLE
//   403 NOT_A_MEMBER | FORBIDDEN (editor)
//   404 MEMBERSHIP_NOT_FOUND (not an active member of this org)
//   409 ALREADY_OFFICER { role } | PROMOTE_FAILED
orgRoutes.post('/:orgId/members', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const targetId = body && typeof body === 'object' ? Number(body.user_id) : NaN;
  if (!Number.isSafeInteger(targetId) || targetId <= 0) {
    return c.json({ error: 'INVALID_USER_ID' }, 400);
  }
  const role = body?.role;
  if (role !== 'admin' && role !== 'editor') return c.json({ error: 'INVALID_ROLE' }, 400);

  const officer = await c.env.DB.prepare(
    'SELECT role FROM org_members WHERE org_id = ? AND user_id = ?',
  )
    .bind(member.orgId, targetId)
    .first<{ role: string }>();
  if (officer) return c.json({ error: 'ALREADY_OFFICER', role: officer.role }, 409);

  const membership = await c.env.DB.prepare(
    `SELECT 1 AS hit FROM org_memberships WHERE org_id = ? AND user_id = ? AND status = 'active'`,
  )
    .bind(member.orgId, targetId)
    .first();
  if (!membership) return c.json({ error: 'MEMBERSHIP_NOT_FOUND' }, 404);

  const org = await c.env.DB.prepare('SELECT name, profile_picture FROM organizations WHERE id = ?')
    .bind(member.orgId)
    .first<{ name: string; profile_picture: string | null }>();

  const [inserted] = (await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO org_members (org_id, user_id, role)
       SELECT ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM org_memberships
                       WHERE org_id = ? AND user_id = ? AND status = 'active')
       ON CONFLICT(org_id, user_id) DO NOTHING`,
    ).bind(member.orgId, targetId, role, member.orgId, targetId),
    // Same type and copy style as the transfer route's notification, so the
    // activity list needs no new case.
    notificationStatement(
      c.env.DB,
      {
        userId: targetId,
        type: 'org_role_change',
        title: org?.name ?? 'Your organization',
        subtitle:
          role === 'admin'
            ? 'You are now an admin of this organization.'
            : 'You are now an editor of this organization.',
        avatarUrl: org?.profile_picture ?? null,
        thumbnailUrl: null,
        eventId: null,
        orgId: member.orgId,
      },
      {
        sql: 'SELECT 1 FROM org_members WHERE org_id = ? AND user_id = ? AND role = ?',
        params: [member.orgId, targetId, role],
      },
    ),
  ])) as { meta: { changes?: number } }[];
  if ((inserted?.meta?.changes ?? 0) === 0) return c.json({ error: 'PROMOTE_FAILED' }, 409);

  return c.json({ user_id: targetId, role }, 201);
});

// PATCH /orgs/:orgId/members/:userId -- role swap (admin only).
orgRoutes.patch('/:orgId/members/:userId', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const targetId = parseInt(c.req.param('userId'), 10);
  if (Number.isNaN(targetId)) return c.json({ error: 'INVALID_USER_ID' }, 400);

  const body = await c.req.json().catch(() => null);
  const role = body && typeof body.role === 'string' ? body.role : '';
  if (role !== 'admin' && role !== 'editor') return c.json({ error: 'INVALID_ROLE' }, 400);

  const target = await c.env.DB.prepare(
    'SELECT role FROM org_members WHERE org_id = ? AND user_id = ?',
  )
    .bind(member.orgId, targetId)
    .first();
  if (!target) return c.json({ error: 'MEMBER_NOT_FOUND' }, 404);

  // Guard against an org with no admins: demoting the last one would leave
  // nobody able to manage people or promote anyone back.
  if (target.role === 'admin' && role === 'editor') {
    const admins = await c.env.DB.prepare(
      "SELECT COUNT(*) AS c FROM org_members WHERE org_id = ? AND role = 'admin'",
    )
      .bind(member.orgId)
      .first();
    if (((admins?.c as number) ?? 0) <= 1) return c.json({ error: 'LAST_ADMIN' }, 409);
  }

  await c.env.DB.prepare('UPDATE org_members SET role = ? WHERE org_id = ? AND user_id = ?')
    .bind(role, member.orgId, targetId)
    .run();

  return c.json({ user_id: targetId, role });
});

// DELETE /orgs/:orgId/members/:userId -- remove a member (admin only).
orgRoutes.delete('/:orgId/members/:userId', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const targetId = parseInt(c.req.param('userId'), 10);
  if (Number.isNaN(targetId)) return c.json({ error: 'INVALID_USER_ID' }, 400);

  // Removing yourself is "Leave Organization", which has its own last-admin
  // handling — route it there rather than duplicating the check.
  if (targetId === member.userId) return c.json({ error: 'USE_LEAVE_ENDPOINT' }, 400);

  const target = await c.env.DB.prepare(
    'SELECT role FROM org_members WHERE org_id = ? AND user_id = ?',
  )
    .bind(member.orgId, targetId)
    .first();
  if (!target) return c.json({ error: 'MEMBER_NOT_FOUND' }, 404);

  // The Figma trash icon only appears on editor rows. Enforce it: removing a
  // fellow admin should be a deliberate demote-then-remove.
  if (target.role === 'admin') return c.json({ error: 'CANNOT_REMOVE_ADMIN' }, 409);

  await c.env.DB.prepare('DELETE FROM org_members WHERE org_id = ? AND user_id = ?')
    .bind(member.orgId, targetId)
    .run();

  return c.json({ removed: true });
});

// POST /orgs/:orgId/transfer { user_id } -- Transfer presidency (LOOP-362).
//
// Admin only. The target must already be an officer of this org (either
// role); they become admin and the caller becomes editor. An editor can't
// trigger it, and the caller can't target themselves.
//
// ATOMIC, via one D1 batch (a transaction): promote the target, then demote
// the caller -- and the demotion is guarded by EXISTS(target is now admin), so
// if the target row vanished between the check and the batch (removed by
// another admin), the caller keeps admin. The org therefore always ends with
// at least one admin: the last-admin invariant the role PATCH and leave
// routes enforce holds here by construction rather than by a count.
//
// Titles are left alone: "President" is a free-text title an admin edits
// separately (PUT /members/:userId/title), and guessing which of two titles
// to swap would be wrong as often as right.
//
// Responses:
//   200 { transferred: true, admin_user_id, previous_admin_user_id }
//   400 INVALID_USER_ID | CANNOT_TRANSFER_TO_SELF
//   403 NOT_A_MEMBER | FORBIDDEN (editor)
//   404 MEMBER_NOT_FOUND (target is not an officer of this org)
//   409 TRANSFER_FAILED (target left mid-request; nothing changed)
orgRoutes.post('/:orgId/transfer', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const body = await c.req.json().catch(() => null);
  const targetId =
    body && typeof body === 'object' ? Number((body as { user_id?: unknown }).user_id) : NaN;
  if (!Number.isSafeInteger(targetId) || targetId <= 0) {
    return c.json({ error: 'INVALID_USER_ID' }, 400);
  }
  if (targetId === member.userId) return c.json({ error: 'CANNOT_TRANSFER_TO_SELF' }, 400);

  const target = await c.env.DB.prepare(
    'SELECT role FROM org_members WHERE org_id = ? AND user_id = ?',
  )
    .bind(member.orgId, targetId)
    .first();
  if (!target) return c.json({ error: 'MEMBER_NOT_FOUND' }, 404);

  const org = await c.env.DB.prepare('SELECT name, profile_picture FROM organizations WHERE id = ?')
    .bind(member.orgId)
    .first<{ name: string; profile_picture: string | null }>();

  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE org_members SET role = 'admin' WHERE org_id = ? AND user_id = ?`).bind(
      member.orgId,
      targetId,
    ),
    c.env.DB.prepare(
      `UPDATE org_members SET role = 'editor'
        WHERE org_id = ? AND user_id = ?
          AND EXISTS (SELECT 1 FROM org_members t
                       WHERE t.org_id = ? AND t.user_id = ? AND t.role = 'admin')`,
    ).bind(member.orgId, member.userId, member.orgId, targetId),
    // Tell the new admin, in the same transaction so a failed transfer can't
    // announce itself. Guarded the same way.
    notificationStatement(
      c.env.DB,
      {
        userId: targetId,
        type: 'org_role_change',
        title: org?.name ?? 'Your organization',
        subtitle: 'You are now an admin of this organization.',
        avatarUrl: org?.profile_picture ?? null,
        thumbnailUrl: null,
        eventId: null,
        orgId: member.orgId,
      },
      {
        sql: `SELECT 1 FROM org_members WHERE org_id = ? AND user_id = ? AND role = 'admin'`,
        params: [member.orgId, targetId],
      },
    ),
  ]);

  const after = await c.env.DB.prepare(
    'SELECT user_id, role FROM org_members WHERE org_id = ? AND user_id IN (?, ?)',
  )
    .bind(member.orgId, targetId, member.userId)
    .all<{ user_id: number; role: string }>();
  const roleOf = (id: number) => after.results.find((r) => Number(r.user_id) === id)?.role;
  if (roleOf(targetId) !== 'admin' || roleOf(member.userId) !== 'editor') {
    return c.json({ error: 'TRANSFER_FAILED' }, 409);
  }

  return c.json({
    transferred: true,
    admin_user_id: targetId,
    previous_admin_user_id: member.userId,
  });
});

// POST /orgs/:orgId/invites -- Invite Editor (admin only).
//
// Backs InviteEditorModal (LOOP-182). Body: { email, role? }.
orgRoutes.post('/:orgId/invites', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const body = await c.req.json().catch(() => null);
  const email = body && typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const role = body && body.role === 'admin' ? 'admin' : 'editor';

  // Editors must be UT people — same rule the modal enforces client-side, and
  // now the same allow-list as sign-in (LOOP-255). Inviting an address that
  // cannot receive a code would create a membership row nobody can ever claim.
  if (!isAllowedUTEmail(email)) {
    return c.json({ error: 'INVALID_UT_EMAIL', message: UT_EMAIL_ERROR }, 400);
  }

  // If they already have an account and are already in the org, an invite is
  // meaningless — say so rather than creating a row nobody can act on.
  const existing = await c.env.DB.prepare(
    `SELECT 1 AS hit FROM org_members m
     JOIN users u ON u.id = m.user_id
     WHERE m.org_id = ? AND lower(u.email) = ?`,
  )
    .bind(member.orgId, email)
    .first();
  if (existing) {
    return c.json({ error: 'ALREADY_A_MEMBER', message: 'They are already on this team.' }, 409);
  }

  // Re-inviting refreshes the existing invite rather than stacking duplicates,
  // and resets a revoked/expired one back to pending.
  await c.env.DB.prepare(
    `INSERT INTO org_invites (org_id, email, role, invited_by, status, expires_at)
     VALUES (?, ?, ?, ?, 'pending', datetime('now', '+14 days'))
     ON CONFLICT(org_id, email) DO UPDATE SET
       role       = excluded.role,
       invited_by = excluded.invited_by,
       status     = 'pending',
       created_at = datetime('now'),
       expires_at = excluded.expires_at`,
  )
    .bind(member.orgId, email, role, member.userId)
    .run();

  // Send it (LOOP-245). Until now this returned email_sent: false and the
  // invited person was never told anything — the row sat in org_invites
  // waiting for someone who had no reason to look.
  //
  // Note what is NOT rolled back on failure, unlike the verification code
  // above: the invite row stays. An invite is claimed by signing in with the
  // invited address, not by clicking anything in the email, so the row is
  // useful on its own — the admin can simply tell them in person. Deleting it
  // because a mail server hiccuped would destroy the more durable half of the
  // feature to keep the pair consistent.
  //
  // `email_sent` is reported honestly so the modal can say "invited, but we
  // couldn't email them" rather than implying a message went out.
  let emailSent = false;
  try {
    const inviter = await c.env.DB.prepare('SELECT first_name, last_name FROM users WHERE id = ?')
      .bind(member.userId)
      .first<{ first_name: string | null; last_name: string | null }>();

    const inviterName =
      [inviter?.first_name, inviter?.last_name].filter(Boolean).join(' ').trim() ||
      'A Longhorn Loop admin';

    const org = await c.env.DB.prepare('SELECT name FROM organizations WHERE id = ?')
      .bind(member.orgId)
      .first<{ name: string }>();

    await sendEmail(
      c.env,
      orgInviteEmail(
        email,
        org?.name ?? 'an organization',
        inviterName,
        role,
        c.env.EMAIL_FROM || DEFAULT_EMAIL_FROM,
      ),
    );
    emailSent = true;
  } catch (err) {
    console.error('Could not send org invite to', email, err);
  }

  return c.json({ invited: true, email, role, email_sent: emailSent }, 201);
});

// DELETE /orgs/:orgId/invites/:inviteId -- revoke a pending invite (admin only).
orgRoutes.delete('/:orgId/invites/:inviteId', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const inviteId = parseInt(c.req.param('inviteId'), 10);
  if (Number.isNaN(inviteId)) return c.json({ error: 'INVALID_INVITE_ID' }, 400);

  await c.env.DB.prepare("UPDATE org_invites SET status = 'revoked' WHERE id = ? AND org_id = ?")
    .bind(inviteId, member.orgId)
    .run();

  return c.json({ revoked: true });
});

// POST /orgs/:orgId/leave -- "Leave Organization", pinned at the bottom of the
// Members tab.
orgRoutes.post('/:orgId/leave', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);

  // Same last-admin guard as the demote path: an org with zero admins is
  // unrecoverable through the UI.
  if (member.role === 'admin') {
    const admins = await c.env.DB.prepare(
      "SELECT COUNT(*) AS c FROM org_members WHERE org_id = ? AND role = 'admin'",
    )
      .bind(member.orgId)
      .first();
    if (((admins?.c as number) ?? 0) <= 1) {
      return c.json(
        {
          error: 'LAST_ADMIN',
          message: 'Promote another member to admin before leaving.',
        },
        409,
      );
    }
  }

  await c.env.DB.prepare('DELETE FROM org_members WHERE org_id = ? AND user_id = ?')
    .bind(member.orgId, member.userId)
    .run();

  return c.json({ left: true });
});

// GET /orgs/:orgId/events -- Events tab (LOOP-136, list completed in LOOP-240).
//
// Query params mirror the profile's My Events section so the two chip rows
// behave identically and share shared/profileEventFilters.ts:
//   q      free-text over title / description / location
//   filter all | general | academic | social
//   sort   date | alpha    (default date)
//
// `alpha` replaced an earlier `recent` (created_at DESC) in LOOP-240: the
// signed-off Figma frame toggles Date <-> A-Z, and a console with a search
// field is a place you go looking for one named event. Newest-posted-first was
// never in the design. The client's label moved in the same change; the two
// only make sense together.
//
// Unlike the profile grid this does NOT hide past events. A console exists to
// fix things, and the event most likely to need fixing is the one that just
// happened. `date` therefore sorts upcoming-soonest-first and lets past events
// fall below in reverse-chronological order, so the top of the list is always
// the next thing out the door.
//
// Each row carries is_past so the client can split the list into Upcoming and
// Past sections (LOOP-132) without re-deriving "has this ended" in JavaScript
// — the fallback for a NULL end_datetime is the sort of detail that would
// drift the moment it existed twice. It is computed from PAST_EVENT_CONDITION,
// the same predicate the profile's history screen uses.
//
// Archived events stay hidden: is_archived is the cleanup job's soft delete
// (LOOP-150), not something a manager can act on. That means is_past reduces
// to "has ended" here, and an archived event lands in NEITHER section rather
// than silently falling into Past.
//
// TABS (LOOP-360). `tab=upcoming|drafts|past` narrows the list to one segment
// of the redesigned console. Omitted keeps the pre-LOOP-360 behaviour -- every
// PUBLISHED event, upcoming first -- so a client that has not learned about
// drafts never sees one appear in its Upcoming section. Drafts are this
// route's alone: it is team-only (resolveMembership), which is the whole of
// "only the org team sees drafts". Each row carries status, capacity and
// maybe_count; `counts` sizes all three segments regardless of q/filter, like
// the profile's tab counts. Upcoming sorts soonest first, Past most recent
// first, Drafts most recently edited first (a draft may have no date to sort
// by). An undated draft's start_datetime is reported as null.
//
// CANCELLED events are left out of every tab and every count. A cancelled
// event is not upcoming (it isn't happening), not a draft (it can't be
// published) and not past (nothing happened, so there is nothing to check in,
// review or award points for) -- listing it anywhere made the console offer
// actions that no longer apply, and the counts disagreed with what the org
// page shows the public.
orgRoutes.get('/:orgId/events', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);

  const rawFilter = c.req.query('filter') ?? 'all';
  if (!isProfileEventFilter(rawFilter)) {
    return c.json({ error: 'INVALID_FILTER', valid: PROFILE_EVENT_FILTERS }, 400);
  }

  const rawTab = c.req.query('tab');
  if (rawTab !== undefined && !isOrgEventTab(rawTab)) {
    return c.json({ error: 'INVALID_TAB', valid: ORG_EVENT_TABS }, 400);
  }
  const tab: OrgEventTab | null = rawTab ?? null;

  const sort = c.req.query('sort') === 'alpha' ? 'alpha' : 'date';
  const search = (c.req.query('q') ?? '').trim();

  const binds: unknown[] = [member.orgId];

  let searchClause = '';
  if (search) {
    // Escape LIKE wildcards, same as /users/me/events: searching for "50%"
    // should not match everything.
    const escaped = search.replace(/[\\%_]/g, (ch) => `\\${ch}`);
    searchClause = ` AND (e.title LIKE ? ESCAPE '\\'
                          OR e.description LIKE ? ESCAPE '\\'
                          OR e.location_full LIKE ? ESCAPE '\\')`;
    binds.push(`%${escaped}%`, `%${escaped}%`, `%${escaped}%`);
  }

  // Chip filter: the creator's event_type when set, interest-bucket tags
  // otherwise. Shared with the other chip row so the two can't drift (LOOP-274).
  const category = profileEventFilterClause(rawFilter);
  binds.push(...category.params);

  // A-Z is a flat ordering on purpose: the client still splits the result into
  // Upcoming and Past, so each section reads alphabetically. Sorting upcoming
  // ahead of past here as well would be invisible in the UI and would make the
  // raw endpoint lie about what "alpha" means.
  //
  // COLLATE NOCASE so "apex" doesn't land after "Zeta" — SQLite's default
  // BINARY compare puts every uppercase letter before every lowercase one. The
  // id tiebreak keeps duplicate titles in a stable order across requests.
  // Ended-ness spelled out rather than via UPCOMING_CONDITION /
  // PAST_EVENT_CONDITION: those now exclude drafts outright (they guard the
  // public grids), and this route is the one place a draft must be listable.
  const hasEnded = `COALESCE(e.end_datetime, e.start_datetime) < ${SQL_NOW_ISO}`;
  const isDraft = `e.status = 'draft'`;
  const tabClause =
    tab === 'drafts'
      ? ` AND ${isDraft}`
      : tab === 'past'
        ? ` AND ${NOT_DRAFT_CONDITION} AND ${hasEnded}`
        : tab === 'upcoming'
          ? ` AND ${NOT_DRAFT_CONDITION} AND NOT (${hasEnded})`
          : ` AND ${NOT_DRAFT_CONDITION}`;

  const dateOrder =
    tab === 'drafts'
      ? 'e.updated_at DESC, e.id DESC'
      : tab === 'past'
        ? 'e.start_datetime DESC, e.id DESC'
        : tab === 'upcoming'
          ? 'e.start_datetime ASC, e.id ASC'
          : `CASE WHEN ${UPCOMING_CONDITION} THEN 0 ELSE 1 END ASC,
             CASE WHEN ${UPCOMING_CONDITION} THEN e.start_datetime END ASC,
             e.start_datetime DESC`;
  const orderBy = sort === 'alpha' ? 'e.title COLLATE NOCASE ASC, e.id ASC' : dateOrder;

  const { results } = await c.env.DB.prepare(
    `SELECT e.id, e.title, e.description, e.start_datetime, e.end_datetime,
            e.location_short, e.location_full, e.image_url, e.theme,
            -- The edit overlay prefills from this row (LOOP-282); without it
            -- the RSVP field opens blank on an event that has a link.
            e.rsvp_url,
            -- The creator's wizard answer (LOOP-274). Named explicitly because
            -- this SELECT lists its columns; the profile's SELECT e.* gets it
            -- for free.
            e.event_type,
            e.view_count, e.rsvp_count, e.save_count,
            -- LOOP-360: the Drafts segment, the "42 / 60" capacity line and
            -- the Maybe count beside Going.
            e.status, e.capacity, e.maybe_count, e.updated_at,
            -- The point category (LOOP-369/365): the edit overlay prefills its
            -- picker from the id, and the row's "Workshops � 20 pts" chip reads
            -- the name and value without a second request to
            -- /points/categories. Subselects rather than a JOIN so the FROM
            -- clause stays one table like the rest of this query. Deleting a
            -- category clears it from its events, so name/points are null
            -- exactly when the id is.
            e.point_category_id,
            (SELECT pc.name FROM org_point_categories pc
              WHERE pc.id = e.point_category_id) AS point_category_name,
            (SELECT pc.points FROM org_point_categories pc
              WHERE pc.id = e.point_category_id) AS point_category_points,
            -- Distinct people checked in (LOOP-363), for the Past row and
            -- the tonight card.
            (SELECT COUNT(*) FROM event_attendance a WHERE a.event_id = e.id) AS checkin_count,
            -- The Past card's "4.6" pill (10463:41473): the mean of the
            -- headline ratings (event_feedback_responses.rating, copied from
            -- the form's first rating question -- lib/eventFeedback.ts
            -- headlineRating) and how many there are. The same number the
            -- Feedback results screen leads with (aggregateFeedback's
            -- average_rating), and the same team-only audience, so it shows
            -- nothing that screen doesn't. NULL / 0 with no rated response.
            (SELECT AVG(fr.rating) FROM event_feedback_responses fr
              WHERE fr.event_id = e.id AND fr.rating IS NOT NULL) AS average_rating,
            (SELECT COUNT(*) FROM event_feedback_responses fr
              WHERE fr.event_id = e.id AND fr.rating IS NOT NULL) AS rating_count,
            CASE WHEN ${PAST_EVENT_CONDITION} THEN 1 ELSE 0 END AS is_past,
            -- The bucket the edit overlay's tag picker should open on. A
            -- user-created event has exactly one; a scraped one may carry
            -- several from the classifier, so the bucket holding the most of
            -- its tags wins (alphabetical tiebreak keeps the answer stable).
            -- Counted rather than read off event_tags.score because score
            -- arrives in migration 0012 and is not in schema.sql, which the
            -- test suite builds from.
            (SELECT t.bucket_id FROM event_tags t
              WHERE t.event_id = e.id
              GROUP BY t.bucket_id
              ORDER BY COUNT(*) DESC, t.bucket_id ASC
              LIMIT 1) AS discovery_bucket
       FROM events e
      WHERE e.host_organization_id = ?
        AND e.is_archived = 0
        AND e.status <> 'cancelled'
        ${tabClause}
        ${searchClause}
        ${category.sql}
      ORDER BY ${orderBy}
      LIMIT 100`,
  )
    .bind(...binds)
    .all();

  // Interest tags per event, so the overlay opens with the current selection
  // already ticked instead of looking like the event has none.
  const events = [];
  for (const event of results as Record<string, unknown>[]) {
    const { results: tags } = await c.env.DB.prepare(
      'SELECT DISTINCT tag FROM event_tags WHERE event_id = ? ORDER BY tag',
    )
      .bind(event.id)
      .all();
    events.push({
      ...presentEventDates(event),
      // SQLite has no boolean, and the client branches on this to pick a
      // section — send a real boolean rather than a 0/1 that reads as truthy.
      is_past: Number(event.is_past) === 1,
      is_draft: event.status === 'draft',
      maybe_count: Number(event.maybe_count ?? 0),
      point_category_id: event.point_category_id === null ? null : Number(event.point_category_id),
      point_category_points:
        event.point_category_points === null ? null : Number(event.point_category_points),
      // One decimal, rounded like aggregateFeedback, so the pill and the
      // results screen never disagree in the last digit.
      average_rating:
        event.average_rating === null || event.average_rating === undefined
          ? null
          : Math.round(Number(event.average_rating) * 10) / 10,
      rating_count: Number(event.rating_count ?? 0),
      tags: (tags as { tag: string }[]).map((t) => t.tag),
    });
  }

  const countRow = await c.env.DB.prepare(
    `SELECT
       SUM(CASE WHEN ${isDraft} THEN 1 ELSE 0 END) AS drafts,
       SUM(CASE WHEN ${NOT_DRAFT_CONDITION} AND NOT (${hasEnded}) THEN 1 ELSE 0 END) AS upcoming,
       SUM(CASE WHEN ${NOT_DRAFT_CONDITION} AND ${hasEnded} THEN 1 ELSE 0 END) AS past
       FROM events e
      WHERE e.host_organization_id = ? AND e.is_archived = 0 AND e.status <> 'cancelled'`,
  )
    .bind(member.orgId)
    .first();

  return c.json({
    tab,
    counts: {
      upcoming: Number(countRow?.upcoming ?? 0),
      drafts: Number(countRow?.drafts ?? 0),
      past: Number(countRow?.past ?? 0),
    },
    events,
    role: member.role,
    // Both roles manage events — schema.sql: an editor "can post/manage
    // events, cannot manage people". This is deliberately NOT role === 'admin'
    // the way the Members tab's can_manage is.
    can_manage: member.role === 'admin' || member.role === 'editor',
  });
});

// GET /orgs/:orgId/analytics -- Analytics tab.
//
// Query params: event_id (filter to one event; "all" or omitted = every event).
//
// Returns the weekly engagement series (Mon-Sun line chart) and per-event
// performance cards.
//
// INSIGHTS V2 (LOOP-370). `range=week|month|semester` (default week) adds,
// beside the original `weekly` and `events` (unchanged, so older clients keep
// working): range, period, series (daily for week, weekly otherwise),
// totals / previous_totals / change vs the previous period, funnel, audience
// (class years, top colleges), sources ("where they found you") and rule-based
// insights. Each `events` row also gains checkin_count and a `funnel`. See
// lib/orgInsights.ts for the definitions and shared/orgInsights.ts for the
// period maths.
orgRoutes.get('/:orgId/analytics', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);

  const eventFilter = c.req.query('event_id');
  const eventId = eventFilter && eventFilter !== 'all' ? parseInt(eventFilter, 10) : null;
  if (eventFilter && eventFilter !== 'all' && Number.isNaN(eventId)) {
    return c.json({ error: 'INVALID_EVENT_ID' }, 400);
  }
  const range = c.req.query('range') ?? 'week';
  if (!isInsightRange(range)) {
    return c.json({ error: 'INVALID_RANGE', valid: INSIGHT_RANGES }, 400);
  }

  const scopeSql = eventId !== null ? 'AND e.id = ?' : '';
  const scopeParams = eventId !== null ? [eventId] : [];

  // Daily engagement over the trailing 7 days. Views, RSVPs and saves each
  // carry their own created_at, so they're unioned into one stream and then
  // grouped — one query instead of three round trips.
  const { results: series } = await c.env.DB.prepare(
    `SELECT day,
            SUM(CASE WHEN kind = 'view'  THEN 1 ELSE 0 END) AS views,
            SUM(CASE WHEN kind = 'rsvp'  THEN 1 ELSE 0 END) AS going,
            SUM(CASE WHEN kind = 'saved' THEN 1 ELSE 0 END) AS saved
     FROM (
       SELECT date(v.created_at) AS day, 'view' AS kind
         FROM event_views v JOIN events e ON e.id = v.event_id
        WHERE e.host_organization_id = ? ${scopeSql}
          AND v.created_at >= datetime('now', '-7 days')
       UNION ALL
       SELECT date(r.created_at) AS day, 'rsvp' AS kind
         FROM event_rsvps r JOIN events e ON e.id = r.event_id
        WHERE e.host_organization_id = ? ${scopeSql}
          AND r.created_at >= datetime('now', '-7 days')
       UNION ALL
       SELECT date(s.created_at) AS day, 'saved' AS kind
         FROM saved_events s JOIN events e ON e.id = s.event_id
        WHERE e.host_organization_id = ? ${scopeSql}
          AND s.created_at >= datetime('now', '-7 days')
     )
     GROUP BY day
     ORDER BY day ASC`,
  )
    .bind(member.orgId, ...scopeParams, member.orgId, ...scopeParams, member.orgId, ...scopeParams)
    .all();

  const { results: events } = await c.env.DB.prepare(
    `SELECT id, title, start_datetime, end_datetime, image_url,
            view_count, rsvp_count, save_count,
            (SELECT COUNT(*) FROM event_attendance a WHERE a.event_id = e.id) AS checkin_count
     FROM events e
     WHERE e.host_organization_id = ? ${scopeSql}
       AND ${NOT_DRAFT_CONDITION}
     ORDER BY COALESCE(e.end_datetime, e.start_datetime) DESC
     LIMIT 50`,
  )
    .bind(member.orgId, ...scopeParams)
    .all();

  const v2 = await computeInsights(c.env.DB, member.orgId, eventId, range);

  return c.json({
    weekly: series,
    events: (events as Record<string, unknown>[]).map((e) => {
      const views = Number(e.view_count ?? 0);
      const going = Number(e.rsvp_count ?? 0);
      return {
        ...e,
        checkin_count: Number(e.checkin_count ?? 0),
        // "Conv. %" in the design = what share of viewers said they're going.
        // Guard the divide: an event with no views yet is 0%, not NaN.
        conversion_rate: views > 0 ? Number(((going / views) * 100).toFixed(1)) : 0,
        funnel: eventFunnel(e),
      };
    }),
    ...v2,
  });
});

// GET /orgs/:orgId/notification-settings -- Figma Frame 470.
orgRoutes.get('/:orgId/notification-settings', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);

  const row = await c.env.DB.prepare(
    'SELECT new_rsvps, new_followers, event_reports, org_team_invites FROM org_notification_settings WHERE org_id = ?',
  )
    .bind(member.orgId)
    .first();

  // No row yet means nobody has changed the defaults — return them rather
  // than writing a row on a read.
  return c.json({
    settings: {
      new_rsvps: row ? Number(row.new_rsvps) === 1 : true,
      new_followers: row ? Number(row.new_followers) === 1 : true,
      event_reports: row ? Number(row.event_reports) === 1 : true,
      org_team_invites: row ? Number(row.org_team_invites) === 1 : true,
    },
  });
});

// PATCH /orgs/:orgId/notification-settings -- admin only.
orgRoutes.patch('/:orgId/notification-settings', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: 'INVALID_BODY' }, 400);

  const keys = ['new_rsvps', 'new_followers', 'event_reports', 'org_team_invites'] as const;
  const current = await c.env.DB.prepare(
    'SELECT new_rsvps, new_followers, event_reports, org_team_invites FROM org_notification_settings WHERE org_id = ?',
  )
    .bind(member.orgId)
    .first();

  // Merge over defaults so a PATCH of one toggle doesn't reset the rest.
  const merged = keys.map((key) => {
    if (typeof (body as Record<string, unknown>)[key] === 'boolean') {
      return (body as Record<string, boolean>)[key] ? 1 : 0;
    }
    return current ? Number(current[key]) : 1;
  });

  await c.env.DB.prepare(
    `INSERT INTO org_notification_settings
       (org_id, new_rsvps, new_followers, event_reports, org_team_invites, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(org_id) DO UPDATE SET
       new_rsvps        = excluded.new_rsvps,
       new_followers    = excluded.new_followers,
       event_reports    = excluded.event_reports,
       org_team_invites = excluded.org_team_invites,
       updated_at       = datetime('now')`,
  )
    .bind(member.orgId, ...merged)
    .run();

  return c.json({
    settings: Object.fromEntries(keys.map((key, i) => [key, merged[i] === 1])),
  });
});

// ---------------------------------------------------------------------------
// Public org profile (LOOP-180)
// ---------------------------------------------------------------------------
//
// Figma: "Profile Main" frame, Org account profile, reviewed 2026-06-08.
//
// NOT the console. Everything above this line is the management surface and
// goes through resolveMembership(), which 403s a non-member — which is every
// single person this section exists for. The two screens share an org and a
// follower count and nothing else: one is "run this org", this is "look at
// this org". Reusing GET /orgs/:orgId by relaxing its membership check would
// have leaked the console's analytics totals to the public.
//
// Auth is still required, for symmetry with the public USER profile (which
// needs a caller to enforce blocking) and so `is_following` has a subject.
// Nothing here is user-to-user, so no block filter applies: blocks are between
// people, and an org is not a person. Events an org hosts stay visible even if
// a blocked person happens to have posted them, because on an org profile the
// org is the author — see the commit message.
//
// Declared at the very bottom, below /mine, /search and /register/*, for the
// route-ordering reason those carry in their own comments.

// GET /orgs/:orgId/profile -- header for the public org page.
orgRoutes.get('/:orgId/profile', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const viewerId = await getUserId(c.env.DB, auth.email);
  if (!viewerId) return c.json({ error: 'USER_NOT_FOUND' }, 404);

  const orgId = parseInt(c.req.param('orgId'), 10);
  if (Number.isNaN(orgId)) return c.json({ error: 'INVALID_ORG_ID' }, 400);

  const org = await c.env.DB.prepare(
    `SELECT id, name, slug, profile_picture, verified, category, bio, contact_email,
            join_method, accepting_members, join_question, join_question_required,
            join_url, join_url_type, join_button_label, join_external_confirm
       FROM organizations WHERE id = ?`,
  )
    .bind(orgId)
    .first();
  if (!org) return c.json({ error: 'ORG_NOT_FOUND' }, 404);
  const {
    join_method,
    accepting_members,
    join_question,
    join_question_required,
    join_url,
    join_url_type,
    join_button_label,
    join_external_confirm,
    ...orgFields
  } = org;

  const followers = await c.env.DB.prepare(
    'SELECT COUNT(*) AS c FROM org_followers WHERE org_id = ?',
  )
    .bind(orgId)
    .first();

  const following = await c.env.DB.prepare('SELECT COUNT(*) AS c FROM org_follows WHERE org_id = ?')
    .bind(orgId)
    .first();

  // muted_at rides on the same row (LOOP-339), so the sheet's Mute row knows
  // its state without a second query.
  const isFollowing = await c.env.DB.prepare(
    'SELECT muted_at FROM org_followers WHERE org_id = ? AND user_id = ?',
  )
    .bind(orgId, viewerId)
    .first<{ muted_at: string | null }>();

  // Members get a "Manage" affordance instead of being sent round to Settings
  // to find the console. Deliberately not a permission — the console re-checks
  // membership on every one of its own endpoints.
  const officerRow = await c.env.DB.prepare(
    'SELECT role FROM org_members WHERE org_id = ? AND user_id = ?',
  )
    .bind(orgId, viewerId)
    .first();

  // The People tab (LOOP-334): who runs the org, and how many of them there
  // are. org_members is the management team -- admins and editors -- so that is
  // what both of these count; there is no regular-member role yet (LOOP-336).
  //
  // Names and role only. No email, no user id: the console's /members route
  // carries those and stays members-only, while this page is readable by any
  // signed-in student, and "who are the officers" is the public half of that.
  const { results: leaders } = await c.env.DB.prepare(
    `SELECT u.first_name, u.last_name, m.role, m.title
       FROM org_members m
       JOIN users u ON u.id = m.user_id
      WHERE m.org_id = ?
      ORDER BY CASE m.role WHEN 'admin' THEN 0 ELSE 1 END, u.first_name ASC, u.last_name ASC`,
  )
    .bind(orgId)
    .all();

  // The social squares under the bio (LOOP-337). Public, like the bio.
  const { results: socials } = await c.env.DB.prepare(
    'SELECT platform, url FROM org_socials WHERE org_id = ? ORDER BY created_at ASC, platform ASC',
  )
    .bind(orgId)
    .all();

  // Regular members (LOOP-336). member_count now means everyone in the org
  // (org_memberships, officers included) -- the "Members" stat the page draws
  // -- and officer_count carries what member_count used to: the team size.
  const memberCount = await c.env.DB.prepare(
    `SELECT COUNT(*) AS c FROM org_memberships WHERE org_id = ? AND status = 'active'`,
  )
    .bind(orgId)
    .first();
  const membership = await viewerMembership(c.env.DB, orgId, viewerId);

  return c.json({
    socials,
    org: {
      ...orgFields,
      verified: Number(org.verified) === 1,
      follower_count: (followers?.c as number) ?? 0,
      following_count: (following?.c as number) ?? 0,
      member_count: Number(memberCount?.c ?? 0),
      officer_count: leaders.length,
    },
    // Everything the primary button needs (Join / Request To Join / the
    // external link) without a second request. Public: it is what the button
    // does, not a setting only officers may read. The join question is shown
    // before requesting, so it is public too.
    join: {
      method: join_method,
      accepting_members: Number(accepting_members) === 1,
      question: join_question ?? null,
      question_required: Number(join_question_required) === 1,
      url: join_url ?? null,
      url_type: join_url_type ?? null,
      button_label: join_button_label ?? null,
      external_confirm: join_external_confirm,
    },
    // The viewer's state: 'none' | 'pending' | 'member' (+ source, joined_at,
    // request_id). Distinct from is_member below, which predates LOOP-336 and
    // still means "on the officer team" (it drives the Manage button).
    membership,
    leadership: (leaders as Record<string, unknown>[]).map((l) => ({
      first_name: String(l.first_name ?? ''),
      last_name: String(l.last_name ?? ''),
      role: l.role as OrgRole,
      // "President" where the org has set one; the client falls back to the role.
      title: (l.title as string | null) ?? null,
    })),
    is_following: !!isFollowing,
    // Only ever true while following: the mute lives on the follow row.
    is_muted: !!isFollowing?.muted_at,
    is_member: !!officerRow,
    role: (officerRow?.role as string) ?? null,
  });
});

// Socials, public contact email, officer titles (LOOP-337). Admin-only
// writes, like the bio. The reads ride on GET /orgs/:orgId/profile.
//
//   POST   /orgs/:orgId/socials                  { platform, url }
//   DELETE /orgs/:orgId/socials/:platform
//   PUT    /orgs/:orgId/contact-email            { contact_email: string | null }
//   PUT    /orgs/:orgId/members/:userId/title    { title: string | null }
//
// Separate small routes rather than more keys on PATCH /orgs/:orgId and the
// role PATCH: both of those treat a missing key as a malformed request
// (test_org_bio_sql.ts pins it for bio), and widening them would change that.
//
// Not here: "Ask a question", the relay that keeps the asker's email private.
// It needs abuse limits and an officer notification path decided first.
orgRoutes.post('/:orgId/socials', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const suspended = await refuseIfSuspended(c, member.userId);
  if (suspended) return suspended;

  const body = await c.req.json().catch(() => null);
  const platform = body && typeof body.platform === 'string' ? body.platform : '';
  const rawUrl = body && typeof body.url === 'string' ? body.url : '';
  if (!isSocialPlatformId(platform)) return c.json({ error: 'UNKNOWN_PLATFORM' }, 400);
  const label = getSocialPlatform(platform)?.label ?? platform;

  const validated = validateSocialUrl(platform, rawUrl);
  if (!validated.ok) {
    return c.json(
      { error: validated.error, message: socialUrlErrorMessage(validated.error, label) },
      400,
    );
  }

  // Same ordering as /users/me/socials: the more specific ALREADY_LINKED wins
  // over the cap.
  const { results: existing } = await c.env.DB.prepare(
    'SELECT platform FROM org_socials WHERE org_id = ?',
  )
    .bind(member.orgId)
    .all();
  if (existing.some((r) => r.platform === platform)) {
    return c.json({ error: 'ALREADY_LINKED', message: `${label} has already been linked` }, 409);
  }
  if (existing.length >= MAX_ORG_SOCIALS) {
    return c.json(
      { error: 'MAX_SOCIALS', message: `An organization can link ${MAX_ORG_SOCIALS} apps.` },
      409,
    );
  }

  // Only a definitive 404/410 blocks the save; see probeSocialUrl.
  if ((await probeSocialUrl(validated.url)) === 'not_found') {
    return c.json({ error: 'LINK_NOT_FOUND', message: `${label} link was not found` }, 422);
  }

  await c.env.DB.prepare('INSERT INTO org_socials (org_id, platform, url) VALUES (?, ?, ?)')
    .bind(member.orgId, platform, validated.url)
    .run();
  return c.json({ social: { platform, url: validated.url } }, 201);
});

orgRoutes.delete('/:orgId/socials/:platform', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const platform = c.req.param('platform');
  if (!isSocialPlatformId(platform)) return c.json({ error: 'UNKNOWN_PLATFORM' }, 400);

  await c.env.DB.prepare('DELETE FROM org_socials WHERE org_id = ? AND platform = ?')
    .bind(member.orgId, platform)
    .run();
  // Idempotent, like the user version.
  return c.json({ removed: true });
});

orgRoutes.put('/:orgId/contact-email', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object' || !('contact_email' in body)) {
    return c.json({ error: 'INVALID_BODY' }, 400);
  }
  const parsed = validateContactEmail((body as { contact_email: unknown }).contact_email);
  if (!parsed.ok) {
    return c.json({ error: 'VALIDATION_ERROR', fields: { contact_email: parsed.error } }, 400);
  }

  await c.env.DB.prepare('UPDATE organizations SET contact_email = ? WHERE id = ?')
    .bind(parsed.value, member.orgId)
    .run();
  return c.json({ org: { id: member.orgId, contact_email: parsed.value } });
});

orgRoutes.put('/:orgId/members/:userId/title', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const targetId = parseInt(c.req.param('userId'), 10);
  if (Number.isNaN(targetId)) return c.json({ error: 'INVALID_USER_ID' }, 400);

  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object' || !('title' in body)) {
    return c.json({ error: 'INVALID_BODY' }, 400);
  }
  const parsed = validateOfficerTitle((body as { title: unknown }).title);
  if (!parsed.ok)
    return c.json({ error: 'VALIDATION_ERROR', fields: { title: parsed.error } }, 400);

  const result = await c.env.DB.prepare(
    'UPDATE org_members SET title = ? WHERE org_id = ? AND user_id = ?',
  )
    .bind(parsed.value, member.orgId, targetId)
    .run();
  if ((result.meta as { changes?: number }).changes === 0) {
    return c.json({ error: 'MEMBER_NOT_FOUND' }, 404);
  }
  return c.json({ user_id: targetId, title: parsed.value });
});

// Meeting times (LOOP-319).
//
//   GET    /orgs/:orgId/meetings              members (admin or editor)
//   POST   /orgs/:orgId/meetings              admins
//   PATCH  /orgs/:orgId/meetings/:meetingId   admins
//   DELETE /orgs/:orgId/meetings/:meetingId   admins
//
// READ IS MEMBERS-ONLY ON THE SERVER. Where a student org meets is not public
// the way its events are, and anyone can call this API directly, so the
// landing page showing the section only to members is presentation; this is
// the actual gate. A non-member gets 403 NOT_A_MEMBER, the same answer as the
// rest of the console. Writes are admin-only, like invites and role changes.
orgRoutes.get('/:orgId/meetings', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  return c.json({ meetings: await listMeetings(c.env.DB, member.orgId) });
});

orgRoutes.post('/:orgId/meetings', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const parsed = validateMeeting(body ?? {});
  if (!parsed.ok) return c.json({ error: 'INVALID_MEETING', errors: parsed.errors }, 400);

  if ((await countMeetings(c.env.DB, member.orgId)) >= MAX_MEETINGS_PER_ORG) {
    return c.json(
      {
        error: 'TOO_MANY_MEETINGS',
        message: `An organization can list up to ${MAX_MEETINGS_PER_ORG} meeting times.`,
      },
      409,
    );
  }

  const meeting = await createMeeting(c.env.DB, member.orgId, parsed.value);
  return c.json({ meeting }, 201);
});

orgRoutes.patch('/:orgId/meetings/:meetingId', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const meetingId = parseInt(c.req.param('meetingId'), 10);
  if (Number.isNaN(meetingId)) return c.json({ error: 'INVALID_MEETING_ID' }, 400);

  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const parsed = validateMeeting(body ?? {});
  if (!parsed.ok) return c.json({ error: 'INVALID_MEETING', errors: parsed.errors }, 400);

  const meeting = await updateMeeting(c.env.DB, member.orgId, meetingId, parsed.value);
  if (!meeting) return c.json({ error: 'MEETING_NOT_FOUND' }, 404);
  return c.json({ meeting });
});

orgRoutes.delete('/:orgId/meetings/:meetingId', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const meetingId = parseInt(c.req.param('meetingId'), 10);
  if (Number.isNaN(meetingId)) return c.json({ error: 'INVALID_MEETING_ID' }, 400);

  if (!(await deleteMeeting(c.env.DB, member.orgId, meetingId))) {
    return c.json({ error: 'MEETING_NOT_FOUND' }, 404);
  }
  return c.json({ ok: true });
});

// Updates posts (LOOP-338, v2 LOOP-372).
//
//   GET    /orgs/:orgId/posts?limit=&before=   anyone, signed in or not
//   POST   /orgs/:orgId/posts                  admins and editors (JSON or multipart)
//   PATCH  /orgs/:orgId/posts/:postId          admins and editors
//   DELETE /orgs/:orgId/posts/:postId          admins and editors
//   GET    /orgs/:orgId/posts/:postId/image    whoever may see the post
//   GET    /orgs/:orgId/posts/scheduled                  admins and editors (LOOP-386)
//   PATCH  /orgs/:orgId/posts/scheduled/:postId          admins and editors (LOOP-386)
//   DELETE /orgs/:orgId/posts/scheduled/:postId          admins and editors (LOOP-386)
//
// READ IS PUBLIC, unlike meetings: an org's updates are announcements, as
// public as its events, and the org page they sit on is public. WRITE is the
// whole management team, not admins only -- posting an update is the same
// kind of work as managing events, which editors already do.
//
// V2 (LOOP-372). Audience narrows the read: the public feed shows 'all' posts
// only; a signed-in viewer also sees 'going' posts for events they RSVP'd
// going to; the team sees everything published, plus `scheduled` (posts
// waiting for publish_at) on the first page. Auth on GET is optional -- a bad
// or missing token is simply the public view, as before.
//
// Publishing notifies the audience when push is on (the default, so a
// LOOP-338 client's post notifies followers exactly as before, now with
// members too). A scheduled post notifies when the cron publishes it. Pin,
// unpin and edit never notify.

/** Who is reading an org's posts. Never fails: no or bad auth is the public view. */
async function postViewer(
  c: { req: { header: (k: string) => string | undefined }; env: Env },
  orgId: number,
): Promise<PostViewer & { role: OrgRole | null }> {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  const userId = auth ? await getUserId(c.env.DB, auth.email) : null;
  if (!userId) return { team: false, userId: null, role: null };
  const row = await c.env.DB.prepare(
    'SELECT role FROM org_members WHERE org_id = ? AND user_id = ?',
  )
    .bind(orgId, userId)
    .first<{ role: OrgRole }>();
  return { team: !!row, userId, role: row?.role ?? null };
}

orgRoutes.get('/:orgId/posts', async (c) => {
  const orgId = parseInt(c.req.param('orgId'), 10);
  if (Number.isNaN(orgId)) return c.json({ error: 'INVALID_ORG_ID' }, 400);

  const org = await c.env.DB.prepare('SELECT id FROM organizations WHERE id = ?')
    .bind(orgId)
    .first();
  if (!org) return c.json({ error: 'ORG_NOT_FOUND' }, 404);

  const rawLimit = parseInt(c.req.query('limit') ?? '', 10);
  const limit = Number.isNaN(rawLimit)
    ? ORG_POSTS_PAGE_SIZE
    : Math.min(Math.max(rawLimit, 1), ORG_POSTS_MAX_PAGE_SIZE);
  const rawBefore = c.req.query('before');
  const beforeId = rawBefore ? parseInt(rawBefore, 10) : null;
  if (beforeId !== null && Number.isNaN(beforeId)) {
    return c.json({ error: 'INVALID_CURSOR' }, 400);
  }

  const viewer = await postViewer(c, orgId);
  return c.json(await listOrgPosts(c.env.DB, orgId, { limit, beforeId, viewer }));
});

/** A post body from JSON or multipart (fields as text, plus an `image` file). */
async function readPostSubmission(
  request: Request,
): Promise<{ fields: Record<string, unknown>; image: File | null } | null> {
  const type = request.headers.get('Content-Type') ?? '';
  if (type.includes('multipart/form-data')) {
    const form = await request.formData().catch(() => null);
    if (!form) return null;
    const fields: Record<string, unknown> = {};
    let image: File | null = null;
    for (const [key, value] of form.entries()) {
      if (key === 'image') {
        if (isFileLike(value) && value.size > 0) image = value;
      } else if (typeof value === 'string') fields[key] = value;
    }
    return { fields, image };
  }
  const body = await request.json().catch(() => null);
  return {
    fields: body && typeof body === 'object' ? (body as Record<string, unknown>) : {},
    image: null,
  };
}

/**
 * The attachment checks validateOrgPost can't make: the event is this org's
 * and not a draft; the file is this org's and the post's readers can open it
 * (a post to everyone, or to an event's guests, may only carry a Public file
 * -- the download re-checks the file's own audience, so anything narrower
 * would be a dead link for most of the people the post reaches).
 */
async function postAttachmentErrors(
  db: D1Database,
  orgId: number,
  audience: OrgPostAudience,
  eventId: number | null | undefined,
  fileId: number | null | undefined,
): Promise<Record<string, string>> {
  const errors: Record<string, string> = {};
  if (eventId) {
    const event = await db
      .prepare(
        `SELECT 1 AS ok FROM events e WHERE e.id = ? AND e.host_organization_id = ?
            AND ${NOT_DRAFT_CONDITION}`,
      )
      .bind(eventId, orgId)
      .first();
    if (!event) errors.event_id = "Pick one of this org's published events";
  }
  if (audience === 'going' && !eventId) {
    errors.event_id = 'Pick the event whose guests should get this';
  }
  if (fileId) {
    const file = await db
      .prepare('SELECT audience FROM org_files WHERE id = ? AND org_id = ?')
      .bind(fileId, orgId)
      .first<{ audience: string }>();
    if (!file) errors.file_id = "Pick one of this org's files";
    else if (audience !== 'officers' && file.audience !== 'public') {
      errors.file_id = 'Only Public files can be attached to a post for everyone';
    }
  }
  return errors;
}

/**
 * Poll fields on an edit (LOOP-385), checked against the stored post: the
 * request alone can't say whether the post is (or is becoming) a poll. Only
 * reached for a scheduled post -- both PATCH routes refuse poll changes on a
 * live one, since votes are counted against the options as they were.
 *
 * Turning a poll into another type drops its options; turning a post into a
 * poll needs options in the same request.
 */
function pollEdit(
  v: OrgPostInput,
  existing: Record<string, unknown>,
): {
  errors: Record<string, string>;
  update: { pollOptions?: string[]; pollMulti?: boolean; pollClosesAt?: string | null };
} {
  const errors: Record<string, string> = {};
  const wasPoll = existing.type === 'poll';
  const isPoll = (v.type ?? existing.type) === 'poll';
  if (!isPoll) {
    for (const key of ['poll_options', 'poll_multi', 'poll_closes_at'] as const) {
      if (v[key] !== undefined) errors[key] = 'Only polls have this';
    }
    return {
      errors,
      update: wasPoll ? { pollOptions: [], pollMulti: false, pollClosesAt: null } : {},
    };
  }
  if (!wasPoll && !v.poll_options) {
    errors.poll_options = `Add ${MIN_POLL_OPTIONS} to ${MAX_POLL_OPTIONS} options`;
  }
  // validateOrgPost compared the two only when both were in the request.
  const closes =
    v.poll_closes_at !== undefined
      ? v.poll_closes_at
      : ((existing.poll_closes_at as string | null) ?? null);
  const opens =
    v.publish_at !== undefined
      ? (v.publish_at ?? new Date().toISOString())
      : ((existing.publish_at as string | null) ?? new Date().toISOString());
  if (closes && closes <= opens) errors.poll_closes_at = 'Pick a time after the poll goes live';
  return {
    errors,
    update: {
      pollOptions: v.poll_options,
      pollMulti: v.poll_multi,
      pollClosesAt: v.poll_closes_at,
    },
  };
}

/** The officer's view of one post, poll counts included (LOOP-385). */
async function teamView(db: D1Database, post: OrgPost, userId: number): Promise<OrgPost> {
  const [out] = await attachPolls(db, [post], { team: true, userId });
  return out;
}

/** Did this edit touch anything the moderation check reads? (LOOP-402) */
function editsPostWords(v: { title?: unknown; body?: unknown; poll_options?: unknown }): boolean {
  return v.title !== undefined || v.body !== undefined || v.poll_options !== undefined;
}

/** The post as moderation left it. */
async function rereadPost(db: D1Database, orgId: number, post: OrgPost): Promise<OrgPost> {
  const row = await getOrgPostRow(db, orgId, post.id);
  return row ? toPost(row) : post;
}

/**
 * An unpublished post goes back to unseen while its new words are checked, or
 * "edit and post now" would notify everyone before the check has run.
 */
async function holdScheduledEdit(env: Env, postId: number, edited: boolean): Promise<void> {
  if (edited && isEnforcing(env)) await setState(env.DB, 'org_post', postId, 'pending');
}

function moderatePost(
  c: Context<{ Bindings: Env }>,
  postId: number,
  authorUserId: number,
  trigger: 'create' | 'edit',
): Promise<ModerationResult | null> {
  return moderate(c, { contentType: 'org_post', contentId: postId, trigger, authorUserId });
}

orgRoutes.post('/:orgId/posts', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  const suspended = await refuseIfSuspended(c, member.userId);
  if (suspended) return suspended;
  const db = c.env.DB;

  const sub = await readPostSubmission(c.req.raw);
  if (!sub) return c.json({ error: 'INVALID_BODY' }, 400);
  const parsed = validateOrgPost(sub.fields, true);
  if (!parsed.ok) return c.json({ error: 'INVALID_POST', errors: parsed.errors }, 400);
  const v = parsed.value;
  const audience = v.audience ?? 'all';
  const publishAt = v.publish_at ?? null;

  const errors = await postAttachmentErrors(db, member.orgId, audience, v.event_id, v.file_id);
  if (publishAt && v.pinned) {
    errors.pinned = 'A scheduled post can be pinned for 48 hours, or pinned once it is live';
  }
  if (sub.image) {
    const problem = imageUploadProblem(c.env.EVENT_IMAGES, sub.image.type, sub.image.size);
    if (problem) errors.image = problem;
  }
  if (Object.keys(errors).length) return c.json({ error: 'INVALID_POST', errors }, 400);

  const imageKey = sub.image
    ? await putImageBytes(
        c.env.EVENT_IMAGES!,
        `orgs/${member.orgId}/posts`,
        new Uint8Array(await sub.image.arrayBuffer()),
        sub.image.type,
        sub.image.name,
        { orgId: String(member.orgId), userId: String(member.userId) },
      )
    : null;

  let post = await createOrgPost(db, member.orgId, member.userId, {
    body: v.body!,
    pinned: v.pinned ?? false,
    pin48h: v.pin_48h ?? false,
    type: v.type ?? 'announcement',
    title: v.title ?? null,
    imageKey,
    eventId: v.event_id ?? null,
    fileId: v.file_id ?? null,
    audience,
    push: v.push ?? true,
    publishAt,
    poll:
      v.type === 'poll'
        ? {
            options: v.poll_options ?? [],
            multi: v.poll_multi ?? false,
            closesAt: v.poll_closes_at ?? null,
          }
        : null,
    moderationState: initialState(c.env),
  });

  // Awaited but never allowed to fail the request (notifyPublished catches),
  // for the reason the event create handler gives: the post is already
  // written, and a 500 here would make the officer post it again and
  // double-notify whoever did hear.
  // While moderation is enforcing, it sends these once the check has passed.
  if (post && post.status === 'published' && !isEnforcing(c.env)) {
    await notifyPublished(db, member.orgId, post.id, member.userId);
  }
  // Scheduled posts are checked now rather than when they go out, so there is
  // time to act on the answer (LOOP-402).
  const moderation = post ? await moderatePost(c, post.id, member.userId, 'create') : null;
  if (moderation && post) post = await rereadPost(db, member.orgId, post);
  return c.json(
    {
      post: post ? await teamView(db, post, member.userId) : post,
      ...(moderation && { moderation }),
    },
    201,
  );
});

// PATCH: body, title, type and the pins on any post. Audience, push, event,
// file and publish_at only while the post is still scheduled -- once it is
// out, its audience has been told, and changing who it was for (or what it
// links) after the fact would make the notification they got describe a
// different post. 409 POST_ALREADY_PUBLISHED for those. publish_at: null on
// a scheduled post publishes it now (and notifies).
orgRoutes.patch('/:orgId/posts/:postId', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  const suspended = await refuseIfSuspended(c, member.userId);
  if (suspended) return suspended;
  const db = c.env.DB;

  const postId = parseInt(c.req.param('postId'), 10);
  if (Number.isNaN(postId)) return c.json({ error: 'INVALID_POST_ID' }, 400);

  const raw = await c.req.json().catch(() => null);
  const parsed = validateOrgPost(raw, false);
  if (!parsed.ok) return c.json({ error: 'INVALID_POST', errors: parsed.errors }, 400);
  const v = parsed.value;

  const existing = await getOrgPostRow(db, member.orgId, postId);
  if (!existing) return c.json({ error: 'POST_NOT_FOUND' }, 404);
  const scheduled = existing.published_at === null;
  const input = (raw ?? {}) as Record<string, unknown>;
  const scheduleOnly = [
    'audience',
    'push',
    'event_id',
    'file_id',
    'publish_at',
    // LOOP-385: votes were cast against the options as they were.
    'poll_options',
    'poll_multi',
    'poll_closes_at',
  ].filter((k) => input[k] !== undefined);
  // So is a type change into or out of 'poll'.
  if (v.type !== undefined && v.type !== existing.type) {
    if (v.type === 'poll' || existing.type === 'poll') scheduleOnly.push('type');
  }
  if (!scheduled && scheduleOnly.length > 0) {
    return c.json({ error: 'POST_ALREADY_PUBLISHED', fields: scheduleOnly }, 409);
  }

  const audience = v.audience ?? (existing.audience as OrgPostAudience);
  const eventId =
    v.event_id !== undefined ? v.event_id : ((existing.event_id as number | null) ?? null);
  const fileId =
    v.file_id !== undefined ? v.file_id : ((existing.file_id as number | null) ?? null);
  const errors =
    scheduleOnly.length > 0
      ? await postAttachmentErrors(db, member.orgId, audience, eventId, fileId)
      : {};
  if (scheduled && v.pinned) {
    errors.pinned = 'A scheduled post can be pinned for 48 hours, or pinned once it is live';
  }
  const poll = scheduled ? pollEdit(v, existing) : { errors: {}, update: {} };
  Object.assign(errors, poll.errors);
  if (Object.keys(errors).length) return c.json({ error: 'INVALID_POST', errors }, 400);

  const publishNow = scheduled && input.publish_at !== undefined && v.publish_at === null;
  let post = await updateOrgPost(db, member.orgId, postId, {
    body: v.body,
    title: v.title,
    type: v.type,
    pinned: v.pinned,
    pin48h: v.pin_48h,
    audience: v.audience,
    push: v.push,
    eventId: v.event_id,
    fileId: v.file_id,
    // "Now" is handled by publishPost below; keep the stored time meanwhile.
    publishAt: publishNow ? undefined : v.publish_at,
    ...poll.update,
  });
  if (!post) return c.json({ error: 'POST_NOT_FOUND' }, 404);
  if (scheduled) await holdScheduledEdit(c.env, postId, editsPostWords(v));
  if (publishNow && (await publishPost(db, member.orgId, postId))) {
    const row = await getOrgPostRow(db, member.orgId, postId);
    if (row) post = toPost(row);
  }
  const moderation = editsPostWords(v)
    ? await moderatePost(c, postId, member.userId, 'edit')
    : null;
  if (moderation) post = await rereadPost(db, member.orgId, post);
  return c.json({
    post: await teamView(db, post, member.userId),
    ...(moderation && { moderation }),
  });
});

orgRoutes.delete('/:orgId/posts/:postId', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);

  const postId = parseInt(c.req.param('postId'), 10);
  if (Number.isNaN(postId)) return c.json({ error: 'INVALID_POST_ID' }, 400);

  const removed = await deleteOrgPost(c.env.DB, member.orgId, postId);
  if (!removed) return c.json({ error: 'POST_NOT_FOUND' }, 404);
  if (removed.imageKey) {
    await c.env.EVENT_IMAGES?.delete(removed.imageKey).catch((err) =>
      console.error(`[orgs] post image delete failed for ${removed.imageKey}:`, err),
    );
  }
  return c.json({ ok: true });
});

// Scheduled posts (LOOP-386): the console's list of posts waiting to go out,
// and the edit / cancel behind each row.
//
// WHY SEPARATE ROUTES rather than narrowing PATCH/DELETE /posts/:postId to
// unpublished posts: those two also pin, unpin and delete LIVE posts from the
// org page's Updates tab (LOOP-338), which must keep working. These are the
// scheduled-only versions: every write is conditional on published_at IS
// NULL, so if the cron publishes the post while an officer has it open, the
// save or the cancel answers 409 ALREADY_PUBLISHED instead of rewriting (or
// silently removing) something its audience was already notified about.
//
// PATCH takes every composer field -- the same validateOrgPost and attachment
// checks as create -- as JSON or multipart, plus `image` (multipart) to
// replace the photo or `remove_image: true` to drop it. A publish_at that is
// null, or no longer in the future, publishes the post now and notifies, the
// way the generic PATCH already treats it (the shared validation reads "a
// time already past" as "now"). Were the post left with a past publish_at for
// any other reason, the */15 cron's `publish_at <= now` read would still send
// it on the next tick.

orgRoutes.get('/:orgId/posts/scheduled', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  return c.json(await listScheduledPosts(c.env.DB, member.orgId));
});

orgRoutes.patch('/:orgId/posts/scheduled/:postId', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  const suspended = await refuseIfSuspended(c, member.userId);
  if (suspended) return suspended;
  const db = c.env.DB;

  const postId = parseInt(c.req.param('postId'), 10);
  if (Number.isNaN(postId)) return c.json({ error: 'INVALID_POST_ID' }, 400);

  const sub = await readPostSubmission(c.req.raw);
  if (!sub) return c.json({ error: 'INVALID_BODY' }, 400);
  const { remove_image: rawRemove, ...fields } = sub.fields;
  const removeImage = rawRemove === true || rawRemove === 'true' || rawRemove === '1';
  const parsed = validateOrgPost(fields, false);
  // A photo-only edit carries no validateOrgPost field, which it reads as
  // "Nothing to change"; the photo is the change.
  const photoOnly =
    !parsed.ok &&
    (sub.image !== null || removeImage) &&
    Object.keys(parsed.errors).length === 1 &&
    parsed.errors.body === 'Nothing to change';
  if (!parsed.ok && !photoOnly) {
    return c.json({ error: 'INVALID_POST', errors: parsed.errors }, 400);
  }
  const v = parsed.ok ? parsed.value : {};

  const existing = await getOrgPostRow(db, member.orgId, postId);
  if (!existing) return c.json({ error: 'POST_NOT_FOUND' }, 404);
  if (existing.published_at !== null) return c.json({ error: 'ALREADY_PUBLISHED' }, 409);

  const audience = v.audience ?? (existing.audience as OrgPostAudience);
  const eventId =
    v.event_id !== undefined ? v.event_id : ((existing.event_id as number | null) ?? null);
  const fileId =
    v.file_id !== undefined ? v.file_id : ((existing.file_id as number | null) ?? null);
  // Always re-checked against the merged post: changing only the audience
  // can make a kept file or a missing event invalid.
  const errors = await postAttachmentErrors(db, member.orgId, audience, eventId, fileId);
  if (v.pinned) {
    errors.pinned = 'A scheduled post can be pinned for 48 hours, or pinned once it is live';
  }
  const poll = pollEdit(v, existing);
  Object.assign(errors, poll.errors);
  if (sub.image) {
    const problem = imageUploadProblem(c.env.EVENT_IMAGES, sub.image.type, sub.image.size);
    if (problem) errors.image = problem;
  }
  if (Object.keys(errors).length) return c.json({ error: 'INVALID_POST', errors }, 400);

  const newImageKey = sub.image
    ? await putImageBytes(
        c.env.EVENT_IMAGES!,
        `orgs/${member.orgId}/posts`,
        new Uint8Array(await sub.image.arrayBuffer()),
        sub.image.type,
        sub.image.name,
        { orgId: String(member.orgId), userId: String(member.userId) },
      )
    : null;
  const dropImage = (key: string | null) => {
    if (!key) return Promise.resolve();
    return (
      c.env.EVENT_IMAGES?.delete(key).catch((err) =>
        console.error(`[orgs] post image delete failed for ${key}:`, err),
      ) ?? Promise.resolve()
    );
  };

  const publishNow = fields.publish_at !== undefined && v.publish_at === null;
  const result = await updateScheduledPost(db, member.orgId, postId, {
    body: v.body,
    title: v.title,
    type: v.type,
    pin48h: v.pin_48h,
    audience: v.audience,
    push: v.push,
    eventId: v.event_id,
    fileId: v.file_id,
    // "Now" is publishPost's job below; keep the stored time meanwhile.
    publishAt: publishNow ? undefined : v.publish_at,
    imageKey: newImageKey ?? (removeImage ? null : undefined),
    ...poll.update,
  });
  if (result === 'published' || result === null) {
    // Lost the race (or the post vanished): the new photo belongs to nothing.
    await dropImage(newImageKey);
    return result === null
      ? c.json({ error: 'POST_NOT_FOUND' }, 404)
      : c.json({ error: 'ALREADY_PUBLISHED' }, 409);
  }
  if (newImageKey || removeImage) await dropImage((existing.image_key as string | null) ?? null);

  let post = result;
  await holdScheduledEdit(c.env, postId, editsPostWords(v));
  if (publishNow && (await publishPost(db, member.orgId, postId))) {
    const row = await getOrgPostRow(db, member.orgId, postId);
    if (row) post = toPost(row);
  }
  const moderation = editsPostWords(v)
    ? await moderatePost(c, postId, member.userId, 'edit')
    : null;
  if (moderation) post = await rereadPost(db, member.orgId, post);
  return c.json({
    post: await teamView(db, post, member.userId),
    ...(moderation && { moderation }),
  });
});

orgRoutes.delete('/:orgId/posts/scheduled/:postId', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);

  const postId = parseInt(c.req.param('postId'), 10);
  if (Number.isNaN(postId)) return c.json({ error: 'INVALID_POST_ID' }, 400);

  const removed = await deleteScheduledPost(c.env.DB, member.orgId, postId);
  if (removed === false) return c.json({ error: 'POST_NOT_FOUND' }, 404);
  if (removed === 'published') return c.json({ error: 'ALREADY_PUBLISHED' }, 409);
  if (removed.imageKey) {
    await c.env.EVENT_IMAGES?.delete(removed.imageKey).catch((err) =>
      console.error(`[orgs] post image delete failed for ${removed.imageKey}:`, err),
    );
  }
  return c.json({ ok: true });
});

// POST /orgs/:orgId/posts/:postId/vote {option_ids:[...]} (LOOP-385)
//
// Replaces the caller's vote; [] withdraws it. Signed in only. The voter must
// be able to read the post -- the same visiblePost rule as the feed and the
// image route, so an officers-only poll can't be voted on (or have its
// option ids probed) by a member, and a 'going' poll only by the guests.
// Scheduled posts are not open: the team can read them, but nobody has been
// asked yet. 404 for a post the caller can't see (as the image route does),
// 400 NOT_A_POLL / INVALID_VOTE, 409 POLL_CLOSED at or after poll_closes_at.
// Returns {post} with the results the voter can now see.
orgRoutes.post('/:orgId/posts/:postId/vote', async (c) => {
  const orgId = parseInt(c.req.param('orgId'), 10);
  const postId = parseInt(c.req.param('postId'), 10);
  if (Number.isNaN(orgId) || Number.isNaN(postId)) {
    return c.json({ error: 'POST_NOT_FOUND' }, 404);
  }
  const viewer = await postViewer(c, orgId);
  if (viewer.userId === null) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const raw = (await c.req.json().catch(() => null)) as { option_ids?: unknown } | null;
  const ids = raw?.option_ids;
  if (!Array.isArray(ids) || !ids.every((id) => Number.isSafeInteger(id) && id > 0)) {
    return c.json({ error: 'INVALID_VOTE', message: 'option_ids must be a list of ids' }, 400);
  }

  const db = c.env.DB;
  const row = await visiblePost(db, orgId, postId, viewer);
  if (!row || row.published_at === null) return c.json({ error: 'POST_NOT_FOUND' }, 404);

  const outcome = await castVote(db, postId, viewer.userId, ids as number[]);
  if (!outcome.ok) {
    return c.json({ error: outcome.error, message: outcome.message }, outcome.status);
  }
  const fresh = await getOrgPostRow(db, orgId, postId);
  if (!fresh) return c.json({ error: 'POST_NOT_FOUND' }, 404);
  const [post] = await attachPolls(db, [postFor(fresh, viewer)], viewer);
  return c.json({ post });
});

// POST /orgs/:orgId/posts/:postId/appeal -- as for events, by any officer.
orgRoutes.post('/:orgId/posts/:postId/appeal', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  const postId = parseInt(c.req.param('postId'), 10);
  if (Number.isNaN(postId) || !(await getOrgPostRow(c.env.DB, member.orgId, postId))) {
    return c.json({ error: 'POST_NOT_FOUND' }, 404);
  }
  const body = (await c.req.json().catch(() => null)) as { explanation?: unknown } | null;
  return appealResponse(
    c,
    await fileAppeal(c, 'org_post', postId, member.userId, body?.explanation),
  );
});

// GET /orgs/:orgId/posts/:postId/image -- the post's photo (LOOP-372), to
// whoever may see the post; 404 to anyone else, and for a post without one.
orgRoutes.get('/:orgId/posts/:postId/image', async (c) => {
  const orgId = parseInt(c.req.param('orgId'), 10);
  const postId = parseInt(c.req.param('postId'), 10);
  if (Number.isNaN(orgId) || Number.isNaN(postId)) return c.json({ error: 'NOT_FOUND' }, 404);
  const viewer = await postViewer(c, orgId);
  const row = await visiblePost(c.env.DB, orgId, postId, viewer);
  if (!row?.image_key) return c.json({ error: 'NOT_FOUND' }, 404);
  if (!c.env.EVENT_IMAGES) return c.json({ error: 'STORAGE_UNAVAILABLE' }, 503);
  const object = await c.env.EVENT_IMAGES.get(String(row.image_key));
  if (!object) return c.json({ error: 'NOT_FOUND' }, 404);
  return new Response(object.body, {
    headers: {
      'Content-Type': object.httpMetadata?.contentType ?? 'application/octet-stream',
      // Public posts' images could be cached harder, but the audience can
      // change while scheduled; private keeps it simple and correct.
      'Cache-Control': 'private, max-age=300',
    },
  });
});

// GET /orgs/:orgId/followers (LOOP-307)
//
// ?cursor=<opaque>&q=<name search>. Returns { entries, nextCursor }. Any
// signed-in user may read it: an org's audience is public in a way a
// student's following list arguably is not, but Loop applies the same rule to
// both (see lib/followLists.ts). People the viewer has blocked, or who blocked
// the viewer, are left out.
orgRoutes.get('/:orgId/followers', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const viewerId = await getUserId(c.env.DB, auth.email);
  if (!viewerId) return c.json({ error: 'USER_NOT_FOUND' }, 404);

  const orgId = parseInt(c.req.param('orgId'), 10);
  if (Number.isNaN(orgId)) return c.json({ error: 'INVALID_ORG_ID' }, 400);

  const org = await c.env.DB.prepare('SELECT 1 FROM organizations WHERE id = ?')
    .bind(orgId)
    .first();
  if (!org) return c.json({ error: 'ORG_NOT_FOUND' }, 404);

  try {
    return c.json(
      await listOrgFollowers(c.env.DB, orgId, {
        viewerId,
        cursor: c.req.query('cursor'),
        q: c.req.query('q'),
      }),
    );
  } catch (err) {
    if (err instanceof InvalidCursorError) return c.json({ error: 'INVALID_CURSOR' }, 400);
    throw err;
  }
});

// GET /orgs/:orgId/profile/events?tab=upcoming|past
//
// The "Organization account" grid. Same shape as the public USER profile's
// events endpoint so one client component renders both.
//
// Distinct from GET /orgs/:orgId/events, which is the console's list: that one
// is member-gated, returns engagement counters and the tag selection an edit
// overlay needs, and deliberately shows past events inline rather than behind
// a toggle. This returns only what a poster tile draws.
//
// Archived events are excluded from BOTH tabs. is_archived is the cleanup
// job's soft delete (LOOP-150), not history — the same call orgs' console
// events list makes. Note this differs from the user profile grid, which
// reuses PAST_EVENT_CONDITION as-is and therefore does surface archived events
// under Past; that predicate is LOOP-200's definition of a user's own history
// and is not this ticket's to redefine.
//
// VIEWER CHECK-IN STATE (LOOP-340). Each row also carries `checkin` -- the
// resolved door window from lib/checkinToken.ts checkinWindow, the same
// function POST /events/:id/checkin enforces -- and `viewer_checked_in`. My
// Orgs' Up next card reads both to swap "View event" for "Check in" while the
// door is open, and for "Checked in" once the caller has an event_attendance
// row (by door scan OR an officer's manual check-in). The window ships as
// times, not just is_open, so the card can re-decide on its own clock: the
// list is cached for 30s+ and a door that opens while the tab sits open
// should not wait for a refetch. The tap still goes through the door QR
// scanner -- there is no "check in without the code" path, by design.
orgRoutes.get('/:orgId/profile/events', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const viewerId = await getUserId(c.env.DB, auth.email);
  if (!viewerId) return c.json({ error: 'USER_NOT_FOUND' }, 404);

  const orgId = parseInt(c.req.param('orgId'), 10);
  if (Number.isNaN(orgId)) return c.json({ error: 'INVALID_ORG_ID' }, 400);

  const rawTab = c.req.query('tab') ?? 'upcoming';
  if (!isPublicProfileTab(rawTab)) {
    return c.json({ error: 'INVALID_TAB', valid: PUBLIC_PROFILE_TABS }, 400);
  }

  const org = await c.env.DB.prepare('SELECT 1 FROM organizations WHERE id = ?')
    .bind(orgId)
    .first();
  if (!org) return c.json({ error: 'ORG_NOT_FOUND' }, 404);

  const condition = rawTab === 'past' ? PAST_EVENT_CONDITION : UPCOMING_CONDITION;
  const order = rawTab === 'past' ? 'DESC' : 'ASC';

  const { results } = await c.env.DB.prepare(
    `SELECT e.*,
            o.profile_picture AS org_profile_picture,
            o.verified        AS org_verified,
            EXISTS (SELECT 1 FROM event_attendance a
                     WHERE a.event_id = e.id AND a.user_id = ?) AS viewer_checked_in
       FROM events e
       LEFT JOIN organizations o ON e.host_organization_id = o.id
      WHERE e.host_organization_id = ?
        AND e.is_archived = 0
        AND ${EVENT_NOT_HIDDEN}
        AND ${condition}
      ORDER BY COALESCE(e.start_datetime, e.end_datetime) ${order}
      LIMIT 100`,
  )
    .bind(viewerId, orgId)
    .all();

  const countRow = await c.env.DB.prepare(
    `SELECT
       SUM(CASE WHEN ${UPCOMING_CONDITION} THEN 1 ELSE 0 END) AS upcoming,
       SUM(CASE WHEN ${PAST_EVENT_CONDITION} THEN 1 ELSE 0 END) AS past
     FROM events e
     WHERE e.host_organization_id = ? AND e.is_archived = 0 AND ${EVENT_NOT_HIDDEN}`,
  )
    .bind(orgId)
    .first();

  const now = Date.now();
  return c.json({
    tab: rawTab,
    events: (results as Record<string, unknown>[]).map((e) => ({
      ...e,
      org_verified: Number(e.org_verified) === 1,
      viewer_checked_in: Number(e.viewer_checked_in) === 1,
      // The UT building the location names (LOOP-340), for My Orgs' "N min
      // walk from <home building>". Resolved here from the text rather than
      // read off latitude / longitude, which scraped events often lack until
      // somebody opens the event page and the client backfills them.
      venue_building: (() => {
        const b = resolveBuilding(
          (e.location_full as string | null) ?? (e.location_short as string | null),
        );
        return b
          ? { code: b.code, name: b.name, latitude: b.latitude, longitude: b.longitude }
          : null;
      })(),
      // A cancelled event keeps its times but has no door (POST /checkin
      // answers 409 EVENT_CANCELLED), so it reports no window at all.
      checkin:
        e.status === 'cancelled'
          ? null
          : checkinWindow(
              {
                start_datetime: (e.start_datetime as string | null) ?? null,
                end_datetime: (e.end_datetime as string | null) ?? null,
                checkin_opens_at: (e.checkin_opens_at as string | null) ?? null,
                checkin_closes_at: (e.checkin_closes_at as string | null) ?? null,
                checkin_paused_at: (e.checkin_paused_at as string | null) ?? null,
              },
              now,
            ),
    })),
    counts: {
      upcoming: Number(countRow?.upcoming ?? 0),
      past: Number(countRow?.past ?? 0),
    },
  });
});

// POST /orgs/:orgId/follow -- the Follow button on the public org profile.
//
// org_followers has existed since migration 0008 and the console has been
// reading a count off it, but nothing ever wrote a row: there was no screen
// with a Follow button on it until this one. Idempotent.
orgRoutes.post('/:orgId/follow', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 404);

  const orgId = parseInt(c.req.param('orgId'), 10);
  if (Number.isNaN(orgId)) return c.json({ error: 'INVALID_ORG_ID' }, 400);

  const org = await c.env.DB.prepare('SELECT 1 FROM organizations WHERE id = ?')
    .bind(orgId)
    .first();
  if (!org) return c.json({ error: 'ORG_NOT_FOUND' }, 404);

  await c.env.DB.prepare(
    `INSERT INTO org_followers (org_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING`,
  )
    .bind(orgId, userId)
    .run();

  return c.json({ following: true });
});

// DELETE /orgs/:orgId/follow -- unfollow. Idempotent.
orgRoutes.delete('/:orgId/follow', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 404);

  const orgId = parseInt(c.req.param('orgId'), 10);
  if (Number.isNaN(orgId)) return c.json({ error: 'INVALID_ORG_ID' }, 400);

  await c.env.DB.prepare('DELETE FROM org_followers WHERE org_id = ? AND user_id = ?')
    .bind(orgId, userId)
    .run();

  return c.json({ following: false });
});

// PUT /orgs/:orgId/mute  { muted: boolean } -- "Mute updates" (LOOP-339).
//
// "Stop notifications, keep following": sets org_followers.muted_at, which
// lib/orgFollowerNotifications reads to skip this follower for every
// org-follower notification. The follow itself, and everything that reads it
// (the Orgs tab's Your Orgs, follower counts, feed signals), is untouched.
//
// FOLLOWERS ONLY. There is nothing to mute without a follow -- no follow, no
// notifications -- so a mute from a non-follower is 409 NOT_FOLLOWING rather
// than a row created on their behalf. That also means a mute can't outlive the
// follow: unfollowing deletes the row, and following again starts unmuted.
//
// Idempotent: muting a muted org keeps the original muted_at.
orgRoutes.put('/:orgId/mute', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 404);

  const orgId = parseInt(c.req.param('orgId'), 10);
  if (Number.isNaN(orgId)) return c.json({ error: 'INVALID_ORG_ID' }, 400);

  const body = await c.req.json().catch(() => null);
  const muted = body && typeof body === 'object' ? (body as { muted?: unknown }).muted : undefined;
  if (typeof muted !== 'boolean') return c.json({ error: 'INVALID_BODY' }, 400);

  const result = await c.env.DB.prepare(
    `UPDATE org_followers
        SET muted_at = ${muted ? `COALESCE(muted_at, ${SQL_NOW_ISO})` : 'NULL'}
      WHERE org_id = ? AND user_id = ?`,
  )
    .bind(orgId, userId)
    .run();
  if ((result.meta as { changes?: number }).changes === 0) {
    return c.json({ error: 'NOT_FOLLOWING' }, 409);
  }

  return c.json({ muted });
});

// ---------------------------------------------------------------------------
// Regular members and join methods (LOOP-336)
// ---------------------------------------------------------------------------
//
//   POST   /orgs/:orgId/join                     { answer?, confirm_external? }
//   DELETE /orgs/:orgId/membership               leave the org / withdraw a request
//   GET    /orgs/:orgId/join-requests?status=    team (admin + editor) reads
//   PATCH  /orgs/:orgId/join-requests/:id        { status: 'approved'|'declined' } admin
//   GET    /orgs/:orgId/join-settings            team
//   PATCH  /orgs/:orgId/join-settings            admin
//   GET    /orgs/:orgId/memberships?q=&activity= team: People > Members
//   POST   /orgs/:orgId/memberships              { user_id } admin: add by hand
//   DELETE /orgs/:orgId/memberships/:userId      admin: remove a regular member
//
// Members live in org_memberships, never org_members, so none of this can
// grant console access. Reads are the whole team, people decisions are admins
// (LOOP-359 brief: admins manage people and settings).

const JOIN_SETTINGS_COLUMNS = `join_method, accepting_members, join_question, join_question_required,
  join_url, join_url_type, join_button_label, join_external_confirm, notify_join_requests`;

function presentJoinSettings(row: Record<string, unknown>) {
  return {
    join_method: row.join_method,
    accepting_members: Number(row.accepting_members) === 1,
    join_question: (row.join_question as string | null) ?? null,
    join_question_required: Number(row.join_question_required) === 1,
    join_url: (row.join_url as string | null) ?? null,
    join_url_type: (row.join_url_type as string | null) ?? null,
    join_button_label: (row.join_button_label as string | null) ?? null,
    join_external_confirm: row.join_external_confirm,
    notify_join_requests: Number(row.notify_join_requests) === 1,
  };
}

/** Signed-in caller + org id + that org's join settings, for the public join routes. */
async function resolveJoinCaller(c: {
  req: { header: (k: string) => string | undefined; param: (k: string) => string };
  env: Env;
}): Promise<
  | { ok: true; userId: number; orgId: number; org: Record<string, unknown> }
  | { ok: false; status: 400 | 401 | 404; error: string }
> {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return { ok: false, status: 401, error: 'UNAUTHORIZED' };
  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return { ok: false, status: 404, error: 'USER_NOT_FOUND' };
  const orgId = parseInt(c.req.param('orgId'), 10);
  if (Number.isNaN(orgId)) return { ok: false, status: 400, error: 'INVALID_ORG_ID' };
  const org = await c.env.DB.prepare(
    `SELECT id, name, profile_picture, ${JOIN_SETTINGS_COLUMNS} FROM organizations WHERE id = ?`,
  )
    .bind(orgId)
    .first();
  if (!org) return { ok: false, status: 404, error: 'ORG_NOT_FOUND' };
  return { ok: true, userId, orgId, org };
}

// POST /orgs/:orgId/join -- the org page's primary button.
//
// What it does depends on organizations.join_method:
//   open      -> member immediately (source 'open')
//   request   -> a pending org_join_requests row; admins are notified. The
//                answer is required when the org marks its question required.
//   external  -> the org joins people off-platform (a form or website). With
//                join_external_confirm 'user_confirms', POSTing
//                { confirm_external: true } after visiting the link ("I
//                applied") queues a PENDING join request with source
//                'external' and no answer; an admin approves it in the same
//                Join Requests queue, and approval makes them a member with
//                source 'external' (LOOP-336, migration 0039 -- it used to
//                admit them on the spot, which the design doesn't). Otherwise
//                the answer is 409 JOIN_VIA_EXTERNAL_LINK with the link: an
//                officer adds them.
//
// Idempotent: already a member -> 200 member; already pending -> 200 pending.
// accepting_members = 0 -> 409 NOT_ACCEPTING_MEMBERS.
//
// Response: { state: 'member' | 'pending', membership } (201 when created).
orgRoutes.post('/:orgId/join', async (c) => {
  const caller = await resolveJoinCaller(c);
  if (!caller.ok) return c.json({ error: caller.error }, caller.status);
  const { userId, orgId, org } = caller;

  const current = await viewerMembership(c.env.DB, orgId, userId);
  if (current.state !== 'none') return c.json({ state: current.state, membership: current });

  if (Number(org.accepting_members) !== 1) {
    return c.json({ error: 'NOT_ACCEPTING_MEMBERS' }, 409);
  }

  const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const method = isJoinMethod(org.join_method) ? org.join_method : 'request';

  // OR IGNORE against the one-pending-per-person partial unique index: a
  // double tap lands on the existing request instead of a 500. Never fails
  // on the notification: the request is recorded, and a 500 would make the
  // student tap again.
  const queueRequest = async (answer: string | null, source: 'in_app' | 'external') => {
    const inserted = await c.env.DB.prepare(
      `INSERT OR IGNORE INTO org_join_requests (org_id, user_id, answer, source)
       VALUES (?, ?, ?, ?)`,
    )
      .bind(orgId, userId, answer, source)
      .run();
    if (inserted.meta.changes > 0) {
      try {
        await notifyAdminsOfJoinRequest(c.env.DB, orgId, userId, source);
      } catch (err) {
        console.error(`[orgs] join request notification failed for org ${orgId}:`, err);
      }
    }
    const membership = await viewerMembership(c.env.DB, orgId, userId);
    return c.json({ state: membership.state, membership }, inserted.meta.changes > 0 ? 201 : 200);
  };

  const becomeMember = async (source: 'open') => {
    await c.env.DB.prepare(
      `INSERT OR IGNORE INTO org_memberships (org_id, user_id, source) VALUES (?, ?, ?)`,
    )
      .bind(orgId, userId, source)
      .run();
    const membership = await viewerMembership(c.env.DB, orgId, userId);
    return c.json({ state: membership.state, membership }, 201);
  };

  if (method === 'open') return becomeMember('open');

  if (method === 'external') {
    if (body.confirm_external === true && org.join_external_confirm === 'user_confirms') {
      return queueRequest(null, 'external');
    }
    return c.json(
      {
        error: 'JOIN_VIA_EXTERNAL_LINK',
        join_url: org.join_url ?? null,
        join_url_type: org.join_url_type ?? null,
        external_confirm: org.join_external_confirm,
      },
      409,
    );
  }

  // In-app request.
  const rawAnswer = body.answer;
  if (rawAnswer !== undefined && rawAnswer !== null && typeof rawAnswer !== 'string') {
    return c.json({ error: 'VALIDATION_ERROR', fields: { answer: 'Must be a string' } }, 400);
  }
  const answer = typeof rawAnswer === 'string' ? rawAnswer.trim() : '';
  if (answer.length > MAX_JOIN_ANSWER) {
    return c.json(
      {
        error: 'VALIDATION_ERROR',
        fields: { answer: `Must be ${MAX_JOIN_ANSWER} characters or fewer` },
      },
      400,
    );
  }
  if (!answer && org.join_question && Number(org.join_question_required) === 1) {
    return c.json({ error: 'VALIDATION_ERROR', fields: { answer: 'Required' } }, 400);
  }

  return queueRequest(answer || null, 'in_app');
});

// DELETE /orgs/:orgId/membership -- "Leave organization" for a regular
// member, and "Cancel request" for a pending one. Idempotent.
//
// An OFFICER is refused (409 OFFICER_LEAVE_TEAM_FIRST): their membership row
// is what "officers are members" rests on, and leaving the team has its own
// last-admin guard (POST /orgs/:orgId/leave). Leave the team, then the org.
orgRoutes.delete('/:orgId/membership', async (c) => {
  const caller = await resolveJoinCaller(c);
  if (!caller.ok) return c.json({ error: caller.error }, caller.status);
  const { userId, orgId } = caller;

  const officer = await c.env.DB.prepare(
    'SELECT 1 AS hit FROM org_members WHERE org_id = ? AND user_id = ?',
  )
    .bind(orgId, userId)
    .first();
  if (officer) return c.json({ error: 'OFFICER_LEAVE_TEAM_FIRST' }, 409);

  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM org_memberships WHERE org_id = ? AND user_id = ?').bind(
      orgId,
      userId,
    ),
    // A withdrawn request is deleted rather than marked declined: nobody
    // declined it, and the admins' history should not say they did.
    c.env.DB.prepare(
      `DELETE FROM org_join_requests WHERE org_id = ? AND user_id = ? AND status = 'pending'`,
    ).bind(orgId, userId),
  ]);
  return c.json({ state: 'none' });
});

// GET /orgs/:orgId/join-requests?status=pending|approved|declined
//
// People > Join Requests (10463:40658). Default pending, oldest first so the
// queue is first come first served; decided requests newest-reviewed first.
orgRoutes.get('/:orgId/join-requests', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);

  const rawStatus = c.req.query('status') ?? 'pending';
  if (!isJoinRequestStatus(rawStatus)) {
    return c.json({ error: 'INVALID_STATUS', valid: ['pending', 'approved', 'declined'] }, 400);
  }

  const order =
    rawStatus === 'pending' ? 'r.created_at ASC, r.id ASC' : 'r.reviewed_at DESC, r.id DESC';
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.answer, r.status, r.source, r.created_at, r.reviewed_at, r.reviewed_by,
            u.id AS user_id, u.first_name, u.last_name, u.email, u.avatar, u.avatar_config,
            u.profile_photo_url, u.year_classification,
            (SELECT major FROM user_majors WHERE user_id = u.id ORDER BY id ASC LIMIT 1) AS major
       FROM org_join_requests r
       JOIN users u ON u.id = r.user_id
      WHERE r.org_id = ? AND r.status = ?
      ORDER BY ${order}
      LIMIT 200`,
  )
    .bind(member.orgId, rawStatus)
    .all();

  const pending = await c.env.DB.prepare(
    `SELECT COUNT(*) AS c FROM org_join_requests WHERE org_id = ? AND status = 'pending'`,
  )
    .bind(member.orgId)
    .first();

  return c.json({
    status: rawStatus,
    requests: (results as Record<string, unknown>[]).map((r) => ({
      id: r.id,
      answer: r.answer ?? null,
      status: r.status,
      // 'external' = "I applied" through the org's own form (migration 0039):
      // no answer to read; the admin checks their form, then approves.
      source: r.source ?? 'in_app',
      created_at: r.created_at,
      reviewed_at: r.reviewed_at ?? null,
      reviewed_by: r.reviewed_by ?? null,
      user: {
        id: r.user_id,
        first_name: r.first_name ?? '',
        last_name: r.last_name ?? '',
        email: r.email,
        avatar: r.avatar ?? null,
        avatar_config: parseStoredAvatarConfig(r.avatar_config),
        profile_photo_url: r.profile_photo_url ?? null,
        year_classification: r.year_classification ?? null,
        major: r.major ?? null,
      },
    })),
    counts: { pending: Number(pending?.c ?? 0) },
    can_manage: member.role === 'admin',
  });
});

// PATCH /orgs/:orgId/join-requests/:requestId { status: 'approved' | 'declined' }
//
// Admin only. Only a PENDING request can be decided (409 ALREADY_REVIEWED
// otherwise); the status guard is in the UPDATE itself, so two admins deciding
// at once can't both win. Approval writes the membership (source 'request')
// and tells the requester; a decline is silent, as the ticket specifies.
orgRoutes.patch('/:orgId/join-requests/:requestId', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const requestId = parseInt(c.req.param('requestId'), 10);
  if (Number.isNaN(requestId)) return c.json({ error: 'INVALID_REQUEST_ID' }, 400);

  const body = await c.req.json().catch(() => null);
  const status = body && typeof body === 'object' ? (body as { status?: unknown }).status : null;
  if (status !== 'approved' && status !== 'declined') {
    return c.json({ error: 'INVALID_STATUS', valid: ['approved', 'declined'] }, 400);
  }

  const request = await c.env.DB.prepare(
    'SELECT id, user_id, status, source FROM org_join_requests WHERE id = ? AND org_id = ?',
  )
    .bind(requestId, member.orgId)
    .first<{ id: number; user_id: number; status: string; source: string | null }>();
  if (!request) return c.json({ error: 'REQUEST_NOT_FOUND' }, 404);

  const decided = await c.env.DB.prepare(
    `UPDATE org_join_requests
        SET status = ?, reviewed_by = ?, reviewed_at = ${SQL_NOW_ISO}
      WHERE id = ? AND org_id = ? AND status = 'pending'`,
  )
    .bind(status, member.userId, requestId, member.orgId)
    .run();
  if (decided.meta.changes === 0) return c.json({ error: 'ALREADY_REVIEWED' }, 409);

  if (status === 'approved') {
    const org = await c.env.DB.prepare(
      'SELECT name, profile_picture FROM organizations WHERE id = ?',
    )
      .bind(member.orgId)
      .first<{ name: string; profile_picture: string | null }>();
    await c.env.DB.batch([
      // An approved external confirmation keeps saying how they came in.
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO org_memberships (org_id, user_id, source) VALUES (?, ?, ?)`,
      ).bind(member.orgId, request.user_id, request.source === 'external' ? 'external' : 'request'),
      joinApprovedNotificationStatement(c.env.DB, request.user_id, {
        id: member.orgId,
        name: org?.name ?? 'Your organization',
        profile_picture: org?.profile_picture ?? null,
      }),
    ]);
  }

  return c.json({
    request: {
      id: requestId,
      user_id: request.user_id,
      status,
      source: request.source ?? 'in_app',
    },
  });
});

// GET /orgs/:orgId/join-settings -- the Join Method screen, for the team.
orgRoutes.get('/:orgId/join-settings', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  const row = await c.env.DB.prepare(
    `SELECT ${JOIN_SETTINGS_COLUMNS} FROM organizations WHERE id = ?`,
  )
    .bind(member.orgId)
    .first();
  if (!row) return c.json({ error: 'ORG_NOT_FOUND' }, 404);
  return c.json({ settings: presentJoinSettings(row), can_manage: member.role === 'admin' });
});

// PATCH /orgs/:orgId/join-settings -- admin only, partial.
//
// Keys (all optional; omitted = unchanged; null / "" clears the nullable text):
//   join_method             'request' | 'external' | 'open'
//   accepting_members       boolean
//   join_question           string <= MAX_JOIN_QUESTION | null
//   join_question_required  boolean
//   join_url                http(s) link (scheme optional) | null
//   join_url_type           'form' | 'website' | null
//   join_button_label       string <= MAX_JOIN_BUTTON_LABEL | null
//   join_external_confirm   'officer_adds' | 'user_confirms'
//   notify_join_requests    boolean
//
// Cross-field rule, checked on the MERGED result: an external join method
// needs a join_url, or the button would open nothing.
orgRoutes.patch('/:orgId/join-settings', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return c.json({ error: 'INVALID_BODY' }, 400);
  }
  const b = body as Record<string, unknown>;
  const has = (k: string) => Object.prototype.hasOwnProperty.call(b, k);
  const errors: Record<string, string> = {};
  const updates: Record<string, unknown> = {};

  const enumField = (key: string, guard: (v: unknown) => boolean, valid: readonly string[]) => {
    if (!has(key)) return;
    if (guard(b[key])) updates[key] = b[key];
    else errors[key] = `Must be one of: ${valid.join(', ')}`;
  };
  const boolField = (key: string) => {
    if (!has(key)) return;
    if (typeof b[key] === 'boolean') updates[key] = b[key] ? 1 : 0;
    else errors[key] = 'Must be a boolean';
  };
  const textField = (key: string, max: number) => {
    if (!has(key)) return;
    const v = b[key];
    if (v === null) updates[key] = null;
    else if (typeof v !== 'string') errors[key] = 'Must be a string or null';
    else if (v.trim().length > max) errors[key] = `Must be ${max} characters or fewer`;
    else updates[key] = v.trim() || null;
  };

  enumField('join_method', isJoinMethod, JOIN_METHODS);
  enumField('join_external_confirm', isJoinExternalConfirm, JOIN_EXTERNAL_CONFIRM);
  if (has('join_url_type') && b.join_url_type === null) updates.join_url_type = null;
  else enumField('join_url_type', isJoinUrlType, JOIN_URL_TYPES);
  boolField('accepting_members');
  boolField('join_question_required');
  boolField('notify_join_requests');
  textField('join_question', MAX_JOIN_QUESTION);
  textField('join_button_label', MAX_JOIN_BUTTON_LABEL);

  // Same link rule as the event RSVP field (shared/externalUrl.ts), so the
  // client's as-you-type check and this agree on what a web address is.
  if (has('join_url')) {
    const raw = b.join_url;
    if (raw === null || raw === '') updates.join_url = null;
    else if (typeof raw !== 'string') errors.join_url = 'Must be a string or null';
    else if (raw.length > MAX_EXTERNAL_URL_LENGTH) errors.join_url = 'That link is too long';
    else {
      const checked = checkExternalUrlInput(raw);
      if (checked.kind === 'valid') updates.join_url = checked.url;
      else if (checked.kind === 'empty') updates.join_url = null;
      else errors.join_url = checked.reason;
    }
  }

  const current = await c.env.DB.prepare(
    `SELECT ${JOIN_SETTINGS_COLUMNS} FROM organizations WHERE id = ?`,
  )
    .bind(member.orgId)
    .first();
  if (!current) return c.json({ error: 'ORG_NOT_FOUND' }, 404);

  const merged = { ...current, ...updates };
  if (merged.join_method === 'external' && !merged.join_url && !errors.join_url) {
    errors.join_url = 'Required when people join through an external link';
  }
  if (Object.keys(errors).length > 0) {
    return c.json({ error: 'VALIDATION_ERROR', fields: errors }, 400);
  }

  const columns = Object.keys(updates);
  if (columns.length > 0) {
    await c.env.DB.prepare(
      `UPDATE organizations SET ${columns.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`,
    )
      .bind(...columns.map((k) => updates[k]), member.orgId)
      .run();
  }
  return c.json({ settings: presentJoinSettings(merged) });
});

// GET /orgs/:orgId/memberships?q=&activity=active|casual|inactive
//
// People > Members (10463:40325). Team only -- it carries emails (Export
// Roster is name + UT email, LOOP-359 brief). Every member, officers included,
// with:
//   checkins_60d / activity  check-ins at this org's events in the last
//                            ACTIVITY_WINDOW_DAYS: 3+ active, 1-2 casual,
//                            0 inactive (shared/orgMembership.ts)
//   role / title             set for officers, null for regular members
//   points / points_status   all-time points and tier name when the org runs
//                            the points program (LOOP-369); null when it is
//                            off. points_enabled says which.
// counts covers every bucket and ignores q / activity, like the profile tabs.
// Unpaged: a student org's roster is hundreds at most, and the activity
// filter is applied after the per-member count anyway.
orgRoutes.get('/:orgId/memberships', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);

  const rawActivity = c.req.query('activity');
  if (rawActivity !== undefined && rawActivity !== 'all' && !isActivityLevel(rawActivity)) {
    return c.json({ error: 'INVALID_ACTIVITY', valid: ['all', ...ACTIVITY_LEVELS] }, 400);
  }
  const activity: ActivityLevel | null = isActivityLevel(rawActivity) ? rawActivity : null;
  const q = (c.req.query('q') ?? '').trim().toLowerCase();

  const { results } = await c.env.DB.prepare(
    `SELECT u.id, u.first_name, u.last_name, u.email, u.avatar, u.avatar_config,
            u.profile_photo_url, u.year_classification,
            (SELECT major FROM user_majors WHERE user_id = u.id ORDER BY id ASC LIMIT 1) AS major,
            m.source, m.joined_at, om.role, om.title,
            ${MEMBER_CHECKINS_SQL} AS checkins
       FROM org_memberships m
       JOIN users u ON u.id = m.user_id
       LEFT JOIN org_members om ON om.org_id = m.org_id AND om.user_id = m.user_id
      WHERE m.org_id = ? AND m.status = 'active'
      ORDER BY u.first_name COLLATE NOCASE ASC, u.last_name COLLATE NOCASE ASC, u.id ASC`,
  )
    .bind(member.orgId)
    .all();

  // Points (LOOP-369): two org-wide reads rather than a subquery per member,
  // then the tier is resolved in JS from the same tierProgress the member's
  // own Your Points screen uses, so the two can't disagree.
  const programOn = await pointsEnabled(c.env.DB, member.orgId);
  const totals = programOn ? await memberPointTotals(c.env.DB, member.orgId) : null;
  const tiers = programOn ? await listTiers(c.env.DB, member.orgId) : [];

  const all = (results as Record<string, unknown>[]).map((r) => {
    const checkins = Number(r.checkins ?? 0);
    const points = totals ? (totals.get(Number(r.id)) ?? 0) : null;
    return {
      user: {
        id: Number(r.id),
        first_name: String(r.first_name ?? ''),
        last_name: String(r.last_name ?? ''),
        email: String(r.email ?? ''),
        avatar: (r.avatar as number | null) ?? null,
        avatar_config: parseStoredAvatarConfig(r.avatar_config),
        profile_photo_url: (r.profile_photo_url as string | null) ?? null,
        year_classification: (r.year_classification as string | null) ?? null,
        major: (r.major as string | null) ?? null,
      },
      source: r.source as string,
      joined_at: r.joined_at as string,
      role: (r.role as string | null) ?? null,
      title: (r.title as string | null) ?? null,
      checkins_60d: checkins,
      activity: activityLevel(checkins),
      points,
      points_status: points === null ? null : (tierProgress(points, tiers).current?.name ?? null),
    };
  });

  const counts = { all: all.length, active: 0, casual: 0, inactive: 0 };
  for (const m of all) counts[m.activity]++;

  const members = all.filter((m) => {
    if (activity && m.activity !== activity) return false;
    if (!q) return true;
    const name = `${m.user.first_name} ${m.user.last_name}`.toLowerCase();
    return name.includes(q) || m.user.email.toLowerCase().includes(q);
  });

  return c.json({
    members,
    counts,
    can_manage: member.role === 'admin',
    points_enabled: programOn,
  });
});

// POST /orgs/:orgId/memberships { user_id } -- an admin adds a member by hand
// (source 'added'): the 'officer_adds' half of an external join method, or
// anyone the org signed up in person. Closes any pending request from them as
// approved, so it doesn't linger in the queue. Idempotent.
orgRoutes.post('/:orgId/memberships', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const body = await c.req.json().catch(() => null);
  const targetId =
    body && typeof body === 'object' ? Number((body as { user_id?: unknown }).user_id) : NaN;
  if (!Number.isSafeInteger(targetId) || targetId <= 0) {
    return c.json({ error: 'INVALID_USER_ID' }, 400);
  }
  const target = await c.env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(targetId).first();
  if (!target) return c.json({ error: 'USER_NOT_FOUND' }, 404);

  const [inserted] = (await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT OR IGNORE INTO org_memberships (org_id, user_id, source) VALUES (?, ?, 'added')`,
    ).bind(member.orgId, targetId),
    c.env.DB.prepare(
      `UPDATE org_join_requests
          SET status = 'approved', reviewed_by = ?, reviewed_at = ${SQL_NOW_ISO}
        WHERE org_id = ? AND user_id = ? AND status = 'pending'`,
    ).bind(member.userId, member.orgId, targetId),
  ])) as { meta: { changes?: number } }[];

  const membership = await viewerMembership(c.env.DB, member.orgId, targetId);
  const created = (inserted?.meta?.changes ?? 0) > 0;
  return c.json({ user_id: targetId, membership }, created ? 201 : 200);
});

// DELETE /orgs/:orgId/memberships/:userId -- remove a regular member (admin).
// Officers are refused (409 IS_OFFICER): remove them from the team first, the
// same demote-then-remove rule the officer routes follow.
orgRoutes.delete('/:orgId/memberships/:userId', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const targetId = parseInt(c.req.param('userId'), 10);
  if (Number.isNaN(targetId)) return c.json({ error: 'INVALID_USER_ID' }, 400);

  const officer = await c.env.DB.prepare(
    'SELECT 1 AS hit FROM org_members WHERE org_id = ? AND user_id = ?',
  )
    .bind(member.orgId, targetId)
    .first();
  if (officer) return c.json({ error: 'IS_OFFICER' }, 409);

  const deleted = await c.env.DB.prepare(
    'DELETE FROM org_memberships WHERE org_id = ? AND user_id = ?',
  )
    .bind(member.orgId, targetId)
    .run();
  return c.json({ removed: deleted.meta.changes > 0 });
});

// ---------------------------------------------------------------------------
// Dues TRACKING (LOOP-340). Loop does not process payments -- no card fields,
// no provider. Officers record what is owed and the org's own payment link,
// members tap Pay (that link, behind the app's external-link warning), and an
// officer marks them paid once the money arrives wherever the org collects
// it. See shared/orgDues.ts and migration 0045.
//
//   GET    /orgs/:orgId/dues                   team: the dues + every member's paid state
//   PUT    /orgs/:orgId/dues                   admin: set / edit the current dues
//   DELETE /orgs/:orgId/dues                   admin: end the period (marks go with it)
//   PUT    /orgs/:orgId/dues/payments/:userId  team: mark a member paid
//   DELETE /orgs/:orgId/dues/payments/:userId  team: mark them unpaid again
//
// WHO. Setting the amount and the link is an admin's call, like the join
// settings: it is what every member is asked to pay, and where. Marking paid
// is the whole TEAM's, editors included, because the officer at the table
// taking cash or watching the Venmo feed is as often an editor (a treasurer
// is rarely the club's Loop admin), and a wrong mark is one tap to undo.
// (GET /orgs/mine/dues, the member side, is above /:orgId.)
// ---------------------------------------------------------------------------

function presentDues(r: Record<string, unknown>) {
  return {
    id: Number(r.id),
    amount_cents: Number(r.amount_cents),
    label: (r.label as string | null) ?? null,
    due_date: (r.due_date as string | null) ?? null,
    payment_url: (r.payment_url as string | null) ?? null,
  };
}

async function currentDues(db: D1Database, orgId: number) {
  return db
    .prepare(
      `SELECT id, amount_cents, label, due_date, payment_url, updated_at
         FROM org_dues WHERE org_id = ?`,
    )
    .bind(orgId)
    .first<Record<string, unknown>>();
}

orgRoutes.get('/:orgId/dues', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);

  const dues = await currentDues(c.env.DB, member.orgId);
  // Every active member, paid or not, unpaid first so the list reads as the
  // officer's to-do; then by name. With no dues set there is nothing to be
  // paid or unpaid, so the roster is not sent at all.
  const members = dues
    ? (
        await c.env.DB.prepare(
          `SELECT u.id, u.first_name, u.last_name, u.email, p.marked_at
             FROM org_memberships ms
             JOIN users u ON u.id = ms.user_id
             LEFT JOIN org_dues_payments p ON p.dues_id = ? AND p.user_id = ms.user_id
            WHERE ms.org_id = ? AND ms.status = 'active'
            ORDER BY p.marked_at IS NOT NULL, u.first_name COLLATE NOCASE, u.last_name COLLATE NOCASE`,
        )
          .bind(dues.id, member.orgId)
          .all()
      ).results.map((r) => ({
        user: {
          id: Number(r.id),
          first_name: String(r.first_name ?? ''),
          last_name: String(r.last_name ?? ''),
          email: String(r.email ?? ''),
        },
        paid: r.marked_at != null,
        paid_at: (r.marked_at as string | null) ?? null,
      }))
    : [];
  const paid = members.filter((m) => m.paid).length;

  return c.json({
    dues: dues ? presentDues(dues) : null,
    members,
    counts: { members: members.length, paid, unpaid: members.length - paid },
    can_manage: member.role === 'admin',
  });
});

// PUT /orgs/:orgId/dues { amount_cents, label?, due_date?, payment_url? }
//
// Whole-object write (PUT, not PATCH): the form always sends all four, and a
// missing optional key means "none". Upserts on org_id so an edit keeps the
// row's id -- and with it everyone's paid marks. To start a fresh period with
// nobody paid, DELETE first.
orgRoutes.put('/:orgId/dues', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return c.json({ error: 'INVALID_BODY' }, 400);
  }
  const b = body as Record<string, unknown>;
  const errors: Record<string, string> = {};

  const amount = b.amount_cents;
  if (
    typeof amount !== 'number' ||
    !Number.isInteger(amount) ||
    amount <= 0 ||
    amount > MAX_DUES_CENTS
  ) {
    errors.amount_cents = `Must be a whole number of cents, 1 to ${MAX_DUES_CENTS}`;
  }

  let label: string | null = null;
  if (b.label !== undefined && b.label !== null) {
    if (typeof b.label !== 'string') errors.label = 'Must be a string or null';
    else if (b.label.trim().length > MAX_DUES_LABEL) {
      errors.label = `${MAX_DUES_LABEL} characters or fewer`;
    } else label = b.label.trim() || null;
  }

  let dueDate: string | null = null;
  if (b.due_date !== undefined && b.due_date !== null && b.due_date !== '') {
    if (isDuesDate(b.due_date)) dueDate = b.due_date;
    else errors.due_date = 'Must be a date, YYYY-MM-DD';
  }

  // The org's own link, checked like the join link and RSVP links
  // (shared/externalUrl.ts): http(s) only, so a Pay tap can only ever open a
  // web page behind the external-link warning, never an app scheme.
  let paymentUrl: string | null = null;
  if (b.payment_url !== undefined && b.payment_url !== null) {
    if (typeof b.payment_url !== 'string') errors.payment_url = 'Must be a string or null';
    else {
      const checked = checkExternalUrlInput(b.payment_url);
      if (checked.kind === 'valid') paymentUrl = checked.url;
      else if (checked.kind === 'invalid') errors.payment_url = checked.reason;
    }
  }

  if (Object.keys(errors).length > 0) {
    return c.json({ error: 'VALIDATION_ERROR', fields: errors }, 400);
  }

  await c.env.DB.prepare(
    `INSERT INTO org_dues (org_id, amount_cents, label, due_date, payment_url, updated_by)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (org_id) DO UPDATE SET
       amount_cents = excluded.amount_cents,
       label        = excluded.label,
       due_date     = excluded.due_date,
       payment_url  = excluded.payment_url,
       updated_by   = excluded.updated_by,
       updated_at   = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
  )
    .bind(member.orgId, amount, label, dueDate, paymentUrl, member.userId)
    .run();

  const dues = await currentDues(c.env.DB, member.orgId);
  return c.json({ dues: dues ? presentDues(dues) : null });
});

// DELETE /orgs/:orgId/dues -- end the current period. Its paid marks go with
// it (explicitly, not by cascade: D1 does not promise foreign_keys is on).
// Idempotent.
orgRoutes.delete('/:orgId/dues', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  if (member.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  await c.env.DB.batch([
    c.env.DB.prepare(
      'DELETE FROM org_dues_payments WHERE dues_id IN (SELECT id FROM org_dues WHERE org_id = ?)',
    ).bind(member.orgId),
    c.env.DB.prepare('DELETE FROM org_dues WHERE org_id = ?').bind(member.orgId),
  ]);
  return c.json({ dues: null });
});

/** The team caller, the current dues and the target member, or the failure. */
async function resolveDuesPayment(c: {
  req: { header: (k: string) => string | undefined; param: (k: string) => string };
  env: Env;
}): Promise<
  | { ok: true; userId: number; duesId: number; targetId: number }
  | { ok: false; status: 400 | 401 | 403 | 404 | 409; error: string }
> {
  const member = await resolveMembership(c);
  if (!member.ok) return member;
  const targetId = parseInt(c.req.param('userId'), 10);
  if (Number.isNaN(targetId)) return { ok: false, status: 400, error: 'INVALID_USER_ID' };
  const dues = await currentDues(c.env.DB, member.orgId);
  if (!dues) return { ok: false, status: 409, error: 'NO_DUES' };
  // Only members owe dues. A follower, or someone removed since, can't be
  // marked -- that would be a paid row nobody could ever see.
  const isMember = await c.env.DB.prepare(
    `SELECT 1 AS hit FROM org_memberships WHERE org_id = ? AND user_id = ? AND status = 'active'`,
  )
    .bind(member.orgId, targetId)
    .first();
  if (!isMember) return { ok: false, status: 404, error: 'MEMBERSHIP_NOT_FOUND' };
  return { ok: true, userId: member.userId, duesId: Number(dues.id), targetId };
}

// PUT /orgs/:orgId/dues/payments/:userId -- mark paid. Idempotent: a second
// mark keeps the first time and officer.
orgRoutes.put('/:orgId/dues/payments/:userId', async (c) => {
  const r = await resolveDuesPayment(c);
  if (!r.ok) return c.json({ error: r.error }, r.status);
  await c.env.DB.prepare(
    'INSERT OR IGNORE INTO org_dues_payments (dues_id, user_id, marked_by) VALUES (?, ?, ?)',
  )
    .bind(r.duesId, r.targetId, r.userId)
    .run();
  return c.json({ user_id: r.targetId, paid: true });
});

// DELETE /orgs/:orgId/dues/payments/:userId -- mark unpaid (undo). Idempotent.
orgRoutes.delete('/:orgId/dues/payments/:userId', async (c) => {
  const r = await resolveDuesPayment(c);
  if (!r.ok) return c.json({ error: r.error }, r.status);
  await c.env.DB.prepare('DELETE FROM org_dues_payments WHERE dues_id = ? AND user_id = ?')
    .bind(r.duesId, r.targetId)
    .run();
  return c.json({ user_id: r.targetId, paid: false });
});
