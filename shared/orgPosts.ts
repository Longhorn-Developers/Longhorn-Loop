/**
 * Org Updates posts (LOOP-338): the shape and the validation, shared so the
 * console's composer and the Worker agree on what a valid post is.
 *
 * ORG-LEVEL, NOT PER-EVENT. event_announcements already covers "the room
 * changed" for one event. These are the org talking about itself
 * ("Applications for the spring cohort close Sep 15"), shown on the org page's
 * Updates tab and attributed to the org, not to the officer who typed it.
 *
 * ONE PIN PER ORG. The frame shows a single Pinned card above the feed, so
 * pinning a post unpins whichever was pinned before. That keeps "the pinned
 * post" a thing the client can render without choosing.
 *
 * Dependency-free so both app/ and server/ can import it.
 */

import type { ModerationState } from './moderation';

/**
 * POST UPDATE V2 (LOOP-372, frame 10463:42203). A post gains a type, an
 * optional title, image, event and file, an audience, a push toggle, a 48 h
 * pin and a scheduled publish time. Every new field is optional with the
 * LOOP-338 behaviour as its default -- an announcement, to everyone, notified,
 * published now -- so a client that only sends { body, pinned } is unchanged.
 *
 * AUDIENCE decides who is notified AND who can read it:
 *   all       followers + members; the public Updates tab
 *   going     people RSVP'd going to the attached event (event_id required)
 *   officers  the officer team
 * Only 'all' posts appear on the public feed; a 'going' post is shown to the
 * people it was for and to the team, an 'officers' post to the team only.
 */
export const ORG_POST_TYPES = ['announcement', 'reminder', 'recap', 'poll'] as const;
export type OrgPostType = (typeof ORG_POST_TYPES)[number];
export const ORG_POST_AUDIENCES = ['all', 'going', 'officers'] as const;
export type OrgPostAudience = (typeof ORG_POST_AUDIENCES)[number];

export const MAX_ORG_POST_TITLE = 80;
/** "Pin for 48 h" in the composer. */
export const ORG_POST_PIN_HOURS = 48;
/** How far ahead a post may be scheduled. */
export const MAX_ORG_POST_SCHEDULE_DAYS = 60;

/**
 * POLLS (LOOP-385). A 'poll' post's body is the question; the options are
 * their own rows. 2-6 options, each non-empty, unique ignoring case and
 * spacing (two "Pizza" options would split one opinion across two bars), and
 * at most 80 characters -- one line on a phone-width result bar.
 *
 * Who sees the counts: the team, anyone who has voted, and everyone once the
 * poll has closed (nobody can be swayed by results they can no longer act
 * on, and a closed poll with hidden numbers would hide them for good from
 * the people who missed it). Everyone else gets the options with
 * votes/share/total_votes null, so seeing the leader can't decide the vote.
 */
export const MIN_POLL_OPTIONS = 2;
export const MAX_POLL_OPTIONS = 6;
export const MAX_POLL_OPTION_LENGTH = 80;

export interface OrgPostPollOption {
  id: number;
  label: string;
  /** Null while results are hidden from this viewer (see above). */
  votes: number | null;
  /** Whole percent of voters who picked it, 0-100; null while hidden. On a
   *  multi-select poll the shares can add up to more than 100. */
  share: number | null;
}

export interface OrgPostPoll {
  options: OrgPostPollOption[];
  /** People who voted (not option picks); null while hidden. */
  total_votes: number | null;
  /** The viewer's option ids; null when they have not voted (or are signed out). */
  my_vote: number[] | null;
  multi: boolean;
  closes_at: string | null;
  closed: boolean;
  /** Whether votes/share/total_votes are filled in for this viewer. */
  results_visible: boolean;
}

export interface OrgPostEventCard {
  id: number;
  title: string;
  start_datetime: string | null;
  image_url: string | null;
}

export interface OrgPostFileCard {
  id: number;
  name: string;
  mime: string;
  kind: string;
  /** API path; fetch with the Authorization header. Re-checks the file's audience. */
  download_url: string;
}

export interface OrgPost {
  /** Present only while moderation holds the post back (LOOP-402). */
  moderation_state?: ModerationState;
  id: number;
  org_id: number;
  body: string;
  /** Pinned right now: pinned_at set and pinned_until (if any) still ahead. */
  pinned: boolean;
  /** ISO 8601 UTC ("2026-11-29T18:04:11.123Z"), so "1d" works in every JS engine. */
  created_at: string;
  updated_at: string;
  // ---- LOOP-372. Always present in responses; optional so a LOOP-338 row
  // literal still type-checks.
  type?: OrgPostType;
  title?: string | null;
  /** API path to the image (audience-checked), or null. */
  image_url?: string | null;
  event?: OrgPostEventCard | null;
  file?: OrgPostFileCard | null;
  audience?: OrgPostAudience;
  push?: boolean;
  /** When a 48 h pin lapses; null for an indefinite pin or no pin. */
  pinned_until?: string | null;
  publish_at?: string | null;
  published_at?: string | null;
  status?: 'published' | 'scheduled';
  /** LOOP-385: set on 'poll' posts, null on every other type. */
  poll?: OrgPostPoll | null;
}

/** Longer than an event announcement (200): this is the org's own feed. */
export const MAX_ORG_POST_LENGTH = 1000;
export const ORG_POSTS_PAGE_SIZE = 20;
export const ORG_POSTS_MAX_PAGE_SIZE = 50;

export type OrgPostInput = {
  body?: string;
  pinned?: boolean;
  // LOOP-372
  type?: OrgPostType;
  title?: string | null;
  audience?: OrgPostAudience;
  push?: boolean;
  pin_48h?: boolean;
  /** ISO instant; null on an edit means "publish now". */
  publish_at?: string | null;
  event_id?: number | null;
  file_id?: number | null;
  // LOOP-385. Options arrive trimmed and de-duplicated.
  poll_options?: string[];
  poll_multi?: boolean;
  /** ISO instant; null = never closes. */
  poll_closes_at?: string | null;
};

/** GET /orgs/:orgId/posts. `total` is the "Updates N" on the tab. */
export interface OrgPostsPage {
  posts: OrgPost[];
  total: number;
  nextCursor: number | null;
}

/**
 * GET /orgs/:orgId/posts/scheduled (LOOP-386): posts waiting for a future
 * publish_at, soonest first. `total` is the console's count (the list is
 * capped at 50).
 */
export interface OrgScheduledPostsResponse {
  posts: OrgPost[];
  total: number;
}

const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/**
 * The age beside a post's byline, the frame's "Texas Claude Builder Club · 1d":
 * "now", "5m", "3h", "2d", then a date ("Sep 3") once it is a week old, when a
 * day count stops being the useful thing to know.
 *
 * A device clock a little behind the server's would make a fresh post look
 * like it comes from the future; anything under a minute, negative included,
 * is "now". An unparseable timestamp gives "" so the byline drops the age
 * rather than printing "NaNd".
 */
export function formatPostAge(iso: string, now: Date = new Date()): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return '';
  const minutes = Math.floor((now.getTime() - then.getTime()) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  const date = `${MONTH_SHORT[then.getMonth()]} ${then.getDate()}`;
  return then.getFullYear() === now.getFullYear() ? date : `${date}, ${then.getFullYear()}`;
}

const normalizeOptionLabel = (label: string) => label.replace(/\s+/g, ' ').trim();

/** Why a poll's option list is invalid, or null. Shared with the composer. */
export function pollOptionsProblem(raw: unknown): string | null {
  if (!Array.isArray(raw)) return 'Must be a list of options';
  if (raw.length < MIN_POLL_OPTIONS || raw.length > MAX_POLL_OPTIONS) {
    return `Add ${MIN_POLL_OPTIONS} to ${MAX_POLL_OPTIONS} options`;
  }
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') return 'Each option must be text';
    const label = normalizeOptionLabel(item);
    if (!label) return 'Options can’t be empty';
    if (label.length > MAX_POLL_OPTION_LENGTH) {
      return `Keep each option under ${MAX_POLL_OPTION_LENGTH} characters`;
    }
    const key = label.toLowerCase();
    if (seen.has(key)) return 'Each option must be different';
    seen.add(key);
  }
  return null;
}

export type OrgPostValidation =
  { ok: true; value: OrgPostInput } | { ok: false; errors: Record<string, string> };

const readBool = (v: unknown): boolean | undefined =>
  v === true || v === 'true' || v === '1' || v === 1
    ? true
    : v === false || v === 'false' || v === '0' || v === 0
      ? false
      : undefined;

/**
 * Validates a create (`requireBody`) or an edit (every field optional, at
 * least one present). Cross-row checks (the event and file belong to the org,
 * the file is visible to the post's audience) are the Worker's.
 *
 * Line breaks are kept -- a post is a paragraph or two, unlike a one-line
 * announcement -- but runs of blank lines are collapsed and the ends trimmed.
 */
export function validateOrgPost(
  raw: unknown,
  requireBody: boolean,
  now: Date = new Date(),
): OrgPostValidation {
  const errors: Record<string, string> = {};
  const value: OrgPostInput = {};
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;

  if (input.body !== undefined) {
    if (typeof input.body !== 'string') {
      errors.body = 'Must be text';
    } else {
      const body = input.body
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      if (!body) errors.body = 'Write something first';
      else if (body.length > MAX_ORG_POST_LENGTH) {
        errors.body = `Keep it under ${MAX_ORG_POST_LENGTH} characters`;
      } else value.body = body;
    }
  } else if (requireBody) {
    errors.body = 'Write something first';
  }

  if (input.pinned !== undefined) {
    const pinned = readBool(input.pinned);
    if (pinned === undefined) errors.pinned = 'Must be true or false';
    else value.pinned = pinned;
  }

  // ---- LOOP-372 fields. Multipart sends everything as text, so booleans and
  // ids are accepted as 'true' / '12' as well as true / 12.
  if (input.type !== undefined) {
    if (!(ORG_POST_TYPES as readonly unknown[]).includes(input.type)) {
      errors.type = `Must be one of ${ORG_POST_TYPES.join(', ')}`;
    } else value.type = input.type as OrgPostType;
  }
  if (input.title !== undefined) {
    if (input.title === null || input.title === '') value.title = null;
    else if (typeof input.title !== 'string') errors.title = 'Must be text';
    else {
      const title = input.title.replace(/\s+/g, ' ').trim();
      if (title.length > MAX_ORG_POST_TITLE) {
        errors.title = `Keep it under ${MAX_ORG_POST_TITLE} characters`;
      } else value.title = title || null;
    }
  }
  if (input.audience !== undefined) {
    if (!(ORG_POST_AUDIENCES as readonly unknown[]).includes(input.audience)) {
      errors.audience = `Must be one of ${ORG_POST_AUDIENCES.join(', ')}`;
    } else value.audience = input.audience as OrgPostAudience;
  }
  for (const key of ['push', 'pin_48h'] as const) {
    if (input[key] === undefined) continue;
    const b = readBool(input[key]);
    if (b === undefined) errors[key] = 'Must be true or false';
    else value[key] = b;
  }
  if (value.pinned && value.pin_48h) errors.pin_48h = 'Pick one: pinned, or pinned for 48 hours';
  for (const key of ['event_id', 'file_id'] as const) {
    if (input[key] === undefined) continue;
    if (input[key] === null || input[key] === '') {
      value[key] = null;
      continue;
    }
    const id = Number(input[key]);
    if (!Number.isSafeInteger(id) || id <= 0) errors[key] = 'Must be an id';
    else value[key] = id;
  }
  if (input.publish_at !== undefined) {
    if (input.publish_at === null || input.publish_at === '') value.publish_at = null;
    else {
      const at = typeof input.publish_at === 'string' ? new Date(input.publish_at) : null;
      const max = now.getTime() + MAX_ORG_POST_SCHEDULE_DAYS * 86_400_000;
      if (!at || Number.isNaN(at.getTime())) errors.publish_at = 'Must be a date and time';
      // A time already past (or within the minute) is "now", not an error:
      // the composer's picker defaults to the current minute.
      else if (at.getTime() > max) {
        errors.publish_at = `Schedule at most ${MAX_ORG_POST_SCHEDULE_DAYS} days ahead`;
      } else value.publish_at = at.getTime() <= now.getTime() + 60_000 ? null : at.toISOString();
    }
  }
  // ---- LOOP-385 poll fields. Multipart sends poll_options as a JSON array.
  if (input.poll_options !== undefined) {
    let raw: unknown = input.poll_options;
    if (typeof raw === 'string') {
      try {
        raw = JSON.parse(raw);
      } catch {
        raw = null;
      }
    }
    const problem = pollOptionsProblem(raw);
    if (problem) errors.poll_options = problem;
    else value.poll_options = (raw as string[]).map(normalizeOptionLabel);
  }
  if (input.poll_multi !== undefined) {
    const b = readBool(input.poll_multi);
    if (b === undefined) errors.poll_multi = 'Must be true or false';
    else value.poll_multi = b;
  }
  if (input.poll_closes_at !== undefined) {
    if (input.poll_closes_at === null || input.poll_closes_at === '') value.poll_closes_at = null;
    else {
      const at = typeof input.poll_closes_at === 'string' ? new Date(input.poll_closes_at) : null;
      if (!at || Number.isNaN(at.getTime())) errors.poll_closes_at = 'Must be a date and time';
      else {
        // It has to close after it opens: a scheduled poll goes live at
        // publish_at, an immediate one now.
        const opens = value.publish_at ? new Date(value.publish_at).getTime() : now.getTime();
        if (at.getTime() <= opens) errors.poll_closes_at = 'Pick a time after the poll goes live';
        else value.poll_closes_at = at.toISOString();
      }
    }
  }
  const isPoll = value.type === 'poll';
  if (requireBody && isPoll && !value.poll_options && !errors.poll_options) {
    errors.poll_options = `Add ${MIN_POLL_OPTIONS} to ${MAX_POLL_OPTIONS} options`;
  }
  // A create that isn't a poll must not carry poll fields; an edit can't
  // tell from the request alone (the type may be the stored one), so the
  // route makes that check against the merged post.
  if (requireBody && !isPoll) {
    for (const key of ['poll_options', 'poll_multi', 'poll_closes_at'] as const) {
      if (input[key] !== undefined && !errors[key]) errors[key] = 'Only polls have this';
    }
  }

  if (requireBody && value.audience === 'going' && !value.event_id) {
    errors.event_id = 'Pick the event whose guests should get this';
  }

  if (!requireBody && Object.keys(errors).length === 0 && Object.keys(value).length === 0) {
    errors.body = 'Nothing to change';
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value };
}
