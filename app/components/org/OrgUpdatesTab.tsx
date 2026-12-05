// The org page's Updates tab (LOOP-338).
//
// Figma: "Org Page (Updates Selected)" (10034:37897). A feed of posts written
// as the ORG, not the officer who typed them ("Texas Claude Builder Club ·
// 1d"), with at most one light-orange Pinned card on top.
//
// WHO SEES WHAT. Everyone reads -- GET /orgs/:id/posts is public, like the
// org's events. The management team (admin AND editor; the server allows both)
// also gets the composer above the feed and Pin / Delete under each post.
// Those controls are presentation: every write is checked again on the server
// against org_members, so hiding them is not what keeps a visitor out.
//
// NO EDIT. The server has PATCH for the body, but an edit after followers were
// notified changes what they were told without telling them (creating a post
// is the only thing that notifies). Delete-and-repost is honest about that;
// an edit affordance can come with an "edited" marker if anyone asks.
//
// The query lives in the page (useOrgPosts), not in here, because the tab
// label needs `total` before this tab is ever opened.

import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import { OrgLogo } from '@/app/components/orgs/OrgsUi';
import ProfileEmptyState from '@/app/components/profile/ProfileEmptyState';
import { ApiError, api } from '@/app/lib/api';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { MIN_TAP_TARGET, hitSlopFor } from '@/app/lib/tapTarget';
import { useThemeColors } from '@/app/lib/themeColors';
import {
  MAX_ORG_POST_LENGTH,
  ORG_POSTS_PAGE_SIZE,
  formatPostAge,
  type OrgPost,
  type OrgPostsPage,
} from '@/shared/orgPosts';
import {
  type InfiniteData,
  type UseInfiniteQueryResult,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, Switch, Text, TextInput, View } from 'react-native';

export type OrgPostsQuery = UseInfiniteQueryResult<InfiniteData<OrgPostsPage>, Error>;

/**
 * The org's posts, one page at a time. `total` comes from the first page.
 *
 * No retry on 404: an older deployed Worker has no /posts route, and the page
 * hides the tab when this errors rather than showing a broken one. Retrying a
 * 404 would only delay that.
 */
export function useOrgPosts(orgId: number, token: string | null, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: orgKeys.posts(orgId),
    queryFn: ({ pageParam }) =>
      api.get<OrgPostsPage>(
        `/orgs/${orgId}/posts?limit=${ORG_POSTS_PAGE_SIZE}${
          pageParam ? `&before=${pageParam}` : ''
        }`,
        { token },
      ),
    initialPageParam: null as number | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled,
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 1,
  });
}

export interface OrgUpdatesTabProps {
  orgId: number;
  orgName: string;
  orgPicture: string | null;
  /** Admin or editor: may post, pin and delete. */
  canPost: boolean;
  token: string | null;
  query: OrgPostsQuery;
}

export default function OrgUpdatesTab({
  orgId,
  orgName,
  orgPicture,
  canPost,
  token,
  query,
}: OrgUpdatesTabProps) {
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  const [deleting, setDeleting] = useState<OrgPost | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const posts = query.data?.pages.flatMap((p) => p.posts) ?? [];
  const refresh = () => queryClient.invalidateQueries({ queryKey: orgKeys.posts(orgId) });

  const pin = useMutation({
    mutationFn: (p: OrgPost) =>
      api.patch(`/orgs/${orgId}/posts/${p.id}`, { token, body: { pinned: !p.pinned } }),
    onSuccess: () => {
      setActionError(null);
      refresh();
    },
    onError: () => setActionError('Couldn’t update that post. Try again.'),
  });

  const remove = useMutation({
    mutationFn: (p: OrgPost) => api.delete(`/orgs/${orgId}/posts/${p.id}`, { token }),
    onSuccess: () => {
      setActionError(null);
      refresh();
    },
    onError: () => setActionError('Couldn’t delete that post. Try again.'),
  });

  return (
    <View className="mt-[12px] gap-[12px]">
      {canPost ? <Composer orgId={orgId} token={token} onPosted={refresh} /> : null}

      {actionError ? (
        <Text className="font-roboto text-[12px] text-lhlDestructiveRed">{actionError}</Text>
      ) : null}

      {query.isLoading ? (
        <ActivityIndicator className="mt-[12px]" color={colors.brand} />
      ) : query.isError ? (
        <Pressable accessibilityRole="button" onPress={() => query.refetch()}>
          <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
            Couldn’t load updates. Tap to try again.
          </Text>
        </Pressable>
      ) : posts.length === 0 ? (
        <ProfileEmptyState
          title="No updates yet"
          body={canPost ? 'Posts you share here show up for everyone.' : undefined}
        />
      ) : (
        posts.map((p) => (
          <PostCard
            key={p.id}
            post={p}
            orgName={orgName}
            orgPicture={orgPicture}
            onTogglePin={canPost ? () => pin.mutate(p) : undefined}
            onDelete={canPost ? () => setDeleting(p) : undefined}
            busy={
              (pin.isPending && pin.variables?.id === p.id) ||
              (remove.isPending && remove.variables?.id === p.id)
            }
          />
        ))
      )}

      {query.hasNextPage ? (
        <Pressable
          accessibilityRole="button"
          disabled={query.isFetchingNextPage}
          onPress={() => query.fetchNextPage()}
          className="items-center justify-center"
          style={{ height: MIN_TAP_TARGET }}
        >
          {query.isFetchingNextPage ? (
            <ActivityIndicator color={colors.brand} />
          ) : (
            <Text className="font-roboto-semibold text-[13px] text-lhlAccent">
              Show older updates
            </Text>
          )}
        </Pressable>
      ) : null}

      <ProfileModal
        visible={deleting !== null}
        title="Delete this update?"
        body="It comes off the org page for everyone. Followers who were notified keep the notification."
        onDismiss={() => setDeleting(null)}
        actions={
          <>
            <ModalAction label="Cancel" variant="outline" onPress={() => setDeleting(null)} />
            <ModalAction
              label="Delete"
              variant="destructive"
              onPress={() => {
                if (deleting) remove.mutate(deleting);
                setDeleting(null);
              }}
            />
          </>
        }
      />
    </View>
  );
}

/**
 * One post. Pinned posts get the frame's light-orange card and a "Pinned"
 * label; the label is text, not only colour, so it survives a screen reader
 * and a colour-blind reader alike.
 */
function PostCard({
  post,
  orgName,
  orgPicture,
  onTogglePin,
  onDelete,
  busy,
}: {
  post: OrgPost;
  orgName: string;
  orgPicture: string | null;
  onTogglePin?: () => void;
  onDelete?: () => void;
  busy: boolean;
}) {
  const age = formatPostAge(post.created_at);
  return (
    <View
      className={`gap-[8px] rounded-[16px] border p-[12px] ${
        post.pinned ? 'border-lhlBrandTint bg-lhlBrandTint' : 'border-lhlBorderSoft bg-lhlSurface'
      } ${busy ? 'opacity-60' : ''}`}
    >
      {post.pinned ? (
        <Text className="font-roboto-semibold text-[11px] uppercase tracking-[0.5px] text-lhlAccent">
          Pinned
        </Text>
      ) : null}

      <View className="flex-row items-center gap-[8px]">
        <View
          className="overflow-hidden rounded-full"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <OrgLogo name={orgName} uri={orgPicture} size={28} radius={14} />
        </View>
        <Text numberOfLines={1} className="shrink text-[13px]">
          <Text className="font-roboto-semibold text-lhlInk">{orgName}</Text>
          {age ? (
            <Text className="font-roboto text-lhlSecondaryTextGrey">{` · ${age}`}</Text>
          ) : null}
        </Text>
      </View>

      <Text selectable className="font-roboto text-[14px] leading-[20px] text-lhlInk">
        {post.body}
      </Text>

      {onTogglePin || onDelete ? (
        <View className="flex-row justify-end gap-[20px]">
          {onTogglePin ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={post.pinned ? 'Unpin this update' : 'Pin this update to the top'}
              disabled={busy}
              onPress={onTogglePin}
              hitSlop={hitSlopFor(18)}
            >
              <Text className="font-roboto-semibold text-[12px] text-lhlAccent">
                {post.pinned ? 'Unpin' : 'Pin'}
              </Text>
            </Pressable>
          ) : null}
          {onDelete ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Delete this update"
              disabled={busy}
              onPress={onDelete}
              hitSlop={hitSlopFor(18)}
            >
              <Text className="font-roboto-semibold text-[12px] text-lhlDestructiveRed">
                Delete
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/**
 * The team's composer. Inline rather than a modal so the officer sees the feed
 * they're posting into. The length cap is a hard stop (maxLength), so the
 * counter can't lie; the server applies the same MAX_ORG_POST_LENGTH and the
 * same trimming, and its message is shown if it still refuses.
 */
function Composer({
  orgId,
  token,
  onPosted,
}: {
  orgId: number;
  token: string | null;
  onPosted: () => void;
}) {
  const colors = useThemeColors();
  const [body, setBody] = useState('');
  const [pinned, setPinned] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () => api.post(`/orgs/${orgId}/posts`, { token, body: { body, pinned } }),
    onSuccess: () => {
      setBody('');
      setPinned(false);
      setError(null);
      onPosted();
    },
    onError: (err) => {
      const errors =
        err instanceof ApiError
          ? ((err.body as { errors?: Record<string, string> } | null)?.errors ?? null)
          : null;
      setError(errors?.body ?? 'Couldn’t post that. Try again.');
    },
  });

  const canSubmit = body.trim().length > 0 && !create.isPending;

  return (
    <View className="gap-[10px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface p-[12px]">
      <View>
        <TextInput
          value={body}
          onChangeText={setBody}
          placeholder="Share an update with your followers"
          placeholderTextColor={colors.inkMuted}
          multiline
          maxLength={MAX_ORG_POST_LENGTH}
          textAlignVertical="top"
          accessibilityLabel="Update text"
          className="font-roboto min-h-[64px] text-[14px] leading-[20px] text-lhlInk"
        />
        <Text className="font-roboto self-end text-[10px] text-lhlSecondaryTextGrey">
          {body.length}/{MAX_ORG_POST_LENGTH}
        </Text>
      </View>

      {error ? (
        <Text className="font-roboto text-[12px] text-lhlDestructiveRed">{error}</Text>
      ) : null}

      <View className="flex-row items-center justify-between">
        <View className="flex-row items-center gap-[8px]">
          <Switch
            value={pinned}
            onValueChange={setPinned}
            // theme-exempt: the filled track is brand in both themes, and the
            // knob is white on it either way.
            trackColor={{ false: colors.border, true: colors.brand }}
            thumbColor="#FFFFFF"
            accessibilityLabel="Pin to the top of Updates"
          />
          <Text className="font-roboto text-[12px] text-lhlInk">Pin to top</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !canSubmit }}
          disabled={!canSubmit}
          onPress={() => {
            setError(null);
            create.mutate();
          }}
          className={`items-center justify-center rounded-[8px] bg-lhlBurntOrange px-[20px] ${
            canSubmit ? '' : 'opacity-50'
          }`}
          style={{ height: 36 }}
        >
          {create.isPending ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <Text className="font-roboto-semibold text-[12px] text-white">Post</Text>
          )}
        </Pressable>
      </View>
      <Text className="font-roboto text-[11px] leading-[14px] text-lhlMutedText">
        Followers get a notification when you post. Pinning replaces the current pin.
      </Text>
    </View>
  );
}
