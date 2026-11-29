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

export interface OrgPost {
  id: number;
  org_id: number;
  body: string;
  pinned: boolean;
  /** ISO 8601 UTC ("2026-11-29T18:04:11.123Z"), so "1d" works in every JS engine. */
  created_at: string;
  updated_at: string;
}

/** Longer than an event announcement (200): this is the org's own feed. */
export const MAX_ORG_POST_LENGTH = 1000;
export const ORG_POSTS_PAGE_SIZE = 20;
export const ORG_POSTS_MAX_PAGE_SIZE = 50;

export type OrgPostInput = { body?: string; pinned?: boolean };

export type OrgPostValidation =
  { ok: true; value: OrgPostInput } | { ok: false; errors: Record<string, string> };

/**
 * Validates a create (`requireBody`) or an edit (every field optional, at
 * least one present). Line breaks are kept -- a post is a paragraph or two,
 * unlike a one-line announcement -- but runs of blank lines are collapsed and
 * the ends trimmed.
 */
export function validateOrgPost(raw: unknown, requireBody: boolean): OrgPostValidation {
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
    if (typeof input.pinned !== 'boolean') errors.pinned = 'Must be true or false';
    else value.pinned = input.pinned;
  }

  if (!requireBody && Object.keys(errors).length === 0 && Object.keys(value).length === 0) {
    errors.body = 'Nothing to change';
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value };
}
