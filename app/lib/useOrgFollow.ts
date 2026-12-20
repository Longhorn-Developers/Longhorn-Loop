// Follow / unfollow an organization. Shared by the public org profile and the
// event detail screen's host row so both hit the same idempotent endpoints
// (POST / DELETE /orgs/:orgId/follow) and drop the same caches afterwards.
//
// Callers pass `onSuccess` / `onError` for what is specific to their screen — a
// banner on the profile, a cache patch on the event page — and own the
// "pending" UI by reading `isPending` off the returned mutation.

import { api } from '@/app/lib/api';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useMutation, useQueryClient } from '@tanstack/react-query';

interface FollowResponse {
  following: boolean;
}

interface UseOrgFollowOptions {
  onSuccess?: (result: FollowResponse) => void;
  onError?: () => void;
}

/** `mutate(true)` follows, `mutate(false)` unfollows. */
export function useOrgFollow(
  orgId: number,
  token: string | null,
  { onSuccess, onError }: UseOrgFollowOptions = {},
) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (next: boolean) =>
      next
        ? api.post<FollowResponse>(`/orgs/${orgId}/follow`, { token })
        : api.delete<FollowResponse>(`/orgs/${orgId}/follow`, { token }),
    onSuccess: (result) => {
      // The follower count on the header moves with this, and the console's
      // own header reads the same underlying table, so drop both.
      queryClient.invalidateQueries({ queryKey: orgKeys.publicProfile(orgId) });
      queryClient.invalidateQueries({ queryKey: orgKeys.detail(orgId) });
      // The Orgs tab's Your Orgs list is built from GET /orgs/following, and
      // nothing dropped it, so an org followed from an event page or Discover
      // didn't appear there (and an unfollowed one didn't leave) until the 30s
      // staleTime ran out. The org's follower sheet lists the caller too.
      //
      // Deliberately NOT the whole org tree, and not org.forYou(): Home's Orgs
      // For You row flips its own cached card optimistically (OrgsForYouRow),
      // and a refetch there would reshuffle -- or drop -- the card the user
      // just tapped Follow on.
      queryClient.invalidateQueries({ queryKey: orgKeys.following() });
      queryClient.invalidateQueries({ queryKey: orgKeys.followersAll(orgId) });
      onSuccess?.(result);
    },
    onError: () => onError?.(),
  });
}
