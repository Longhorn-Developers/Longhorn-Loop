// Client side of blocking (LOOP-180): reading who you've blocked, lifting a
// block, and knowing which caches a block change makes stale.
//
// Two screens unblock -- Settings > Blocked accounts (app/settings/blocked.tsx)
// and the "You blocked …" state on a profile (user/[id].tsx) -- and they must
// agree on what to refresh afterwards, or one of them leaves the person's
// events missing from a feed until the 30s staleTime runs out. Hence one
// module rather than two copies of the invalidation list.
//
// Enforcement is the server's (server/src/lib/blocks.ts). Nothing here hides
// anything; it only keeps the client's caches in step with what the server
// will now return.

import { ApiError, api } from '@/app/lib/api';
import {
  events as eventKeys,
  feed as feedKeys,
  org as orgKeys,
  saved as savedKeys,
  user as userKeys,
} from '@/app/lib/queryKeys';
import type { AvatarConfig } from '@/shared/avatar';
import type { QueryClient } from '@tanstack/react-query';

/** The name-and-avatar subset the server sends for someone you blocked. */
export interface BlockedUserStub {
  id: number;
  first_name: string;
  last_name: string;
  avatar: number | null;
  avatar_config: AvatarConfig | null;
  profile_photo_url: string | null;
}

/** A row of GET /users/me/blocks. */
export interface BlockedAccount extends BlockedUserStub {
  year_classification: string | null;
  /** When the block was placed (SQLite datetime, UTC). */
  blocked_at: string;
}

export interface BlockedAccountsResponse {
  users: BlockedAccount[];
}

export function fetchBlockedAccounts(token: string | null): Promise<BlockedAccountsResponse> {
  return api.get<BlockedAccountsResponse>('/users/me/blocks', { token });
}

/** DELETE /users/:id/block. Idempotent server-side, so a double tap is harmless. */
export function unblockUser(userId: number, token: string | null): Promise<{ blocked: boolean }> {
  return api.delete<{ blocked: boolean }>(`/users/${userId}/block`, { token });
}

/**
 * The person behind a profile 404, when the caller is the one who blocked
 * them -- otherwise null.
 *
 * GET /users/:id/profile still answers 404 for a block in either direction,
 * but adds `blocked_by_you` and a stub when the CALLER placed it (see the
 * route in users.worker.ts for why that leaks nothing). Every other 404 --
 * a missing user, or someone who blocked you -- comes back null here and the
 * screen keeps its deliberately uninformative "isn't available" copy.
 */
export function blockedStubFromError(err: unknown): BlockedUserStub | null {
  if (!(err instanceof ApiError) || err.status !== 404) return null;
  const body = err.body as { blocked_by_you?: unknown; user?: unknown } | null;
  if (!body || body.blocked_by_you !== true || !body.user || typeof body.user !== 'object') {
    return null;
  }
  const u = body.user as Partial<BlockedUserStub>;
  if (typeof u.id !== 'number') return null;
  return {
    id: u.id,
    first_name: u.first_name ?? '',
    last_name: u.last_name ?? '',
    avatar: u.avatar ?? null,
    avatar_config: u.avatar_config ?? null,
    profile_photo_url: u.profile_photo_url ?? null,
  };
}

/** "Todd Jenkins", falling back to something speakable for an empty name. */
export function blockedDisplayName(u: Pick<BlockedUserStub, 'first_name' | 'last_name'>): string {
  return `${u.first_name ?? ''} ${u.last_name ?? ''}`.trim() || 'this person';
}

// The segment that identifies each per-id list family, read off queryKeys
// rather than retyped, so renaming a key there can't silently orphan this.
const USER_FOLLOW_LIST = userKeys.followListAll(0)[1];
const ORG_FOLLOWERS = orgKeys.followersAll(0)[1];

/**
 * Invalidate every cache whose server answer depends on who is blocked.
 *
 * Mirrors the server's block filters: the feed, the events lists, event
 * detail + attendees (all under events.all), Saved, your own profile's
 * collections and counts, follower/following lists (user and org), and the
 * Blocked accounts list itself.
 *
 * Deliberately NOT the blocked person's own public profile / events keys:
 * the two callers want opposite things there. A block REMOVES them (the
 * screen is about to pop, and a refetch would flash the 404 state on the way
 * out); an unblock invalidates them so the profile comes back. Each caller
 * handles that one pair itself.
 */
export function invalidateAfterBlockChange(queryClient: QueryClient): void {
  queryClient.invalidateQueries({ queryKey: feedKeys.all });
  queryClient.invalidateQueries({ queryKey: eventKeys.all });
  queryClient.invalidateQueries({ queryKey: savedKeys.all });
  queryClient.invalidateQueries({ queryKey: userKeys.me() });
  queryClient.invalidateQueries({ queryKey: userKeys.myEventsAll() });
  queryClient.invalidateQueries({ queryKey: userKeys.pastEvents() });
  queryClient.invalidateQueries({ queryKey: userKeys.blocked() });
  queryClient.invalidateQueries({
    queryKey: userKeys.all,
    predicate: (q) => q.queryKey[1] === USER_FOLLOW_LIST,
  });
  queryClient.invalidateQueries({
    queryKey: orgKeys.all,
    predicate: (q) => q.queryKey[1] === ORG_FOLLOWERS,
  });
}
