// The org page's Updates tab (LOOP-338).
//
// Figma: "Org Page (Updates Selected)" (10034:37897). A feed of posts written
// as the ORG, not the officer who typed them ("Texas Claude Builder Club ·
// 1d"), with at most one light-orange Pinned card on top.
//
// WHO SEES WHAT. Everyone reads -- GET /orgs/:id/posts is public, like the
// org's events. The management team (admin AND editor; the server allows both)
// also gets a "Post an update" button above the feed, which opens the full
// Post Update composer (app/(tabs)/(home,explore,orgs,profile)/org/[id]/post.tsx, LOOP-377 -- it replaced the
// inline text box this tab had under LOOP-338), and Pin / Delete under each
// post.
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
//
// POLLS (LOOP-385) draw their vote UI under the question (PollCard in
// OrgPostPoll.tsx). Posts appear nowhere else in the app -- the home and
// explore feeds are events only -- so this card is the one place to vote.
//
// ATTACHMENTS (LOOP-372). A post may carry one photo, one linked event and
// one file; the response has always included them, but this card drew none,
// so an officer's photo or sign-up form simply never appeared. They render
// from OrgPostAttachments.tsx (photo under the body, where a reader expects
// it; event and file as rows under the poll, just above the officer
// controls). That file's header covers why the photo and file go through the
// Authorization header rather than PhotoPreview or a web browser.

import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import { PostEventRow, PostFileRow, PostPhoto } from '@/app/components/org/OrgPostAttachments';
import { PollCard } from '@/app/components/org/OrgPostPoll';
import { ConsoleButton } from '@/app/components/org/console/ConsoleUi';
import { OrgLogo } from '@/app/components/orgs/OrgsUi';
import ProfileEmptyState from '@/app/components/profile/ProfileEmptyState';
import { ApiError, api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { MIN_TAP_TARGET } from '@/app/lib/sizing';
import { useThemeColors } from '@/app/lib/themeColors';
import {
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
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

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
  const router = useRouter();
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
      {canPost ? (
        <View className="flex-row">
          <ConsoleButton
            label="Post an update"
            variant="primary"
            onPress={() => router.push(`/org/${orgId}/post`)}
          />
        </View>
      ) : null}

      {actionError ? (
        <Text className="font-roboto text-[12px] text-lhlDestructiveRed">{actionError}</Text>
      ) : null}

      {query.isLoading ? (
        <ActivityIndicator className="mt-[12px]" color={colors.brand} />
      ) : query.isError ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => query.refetch()}
          className="min-h-tap justify-center self-start"
        >
          <Text className="font-roboto text-control text-lhlSecondaryTextGrey">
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
            orgId={orgId}
            token={token}
            orgName={orgName}
            orgPicture={orgPicture}
            onTogglePin={canPost ? () => pin.mutate(p) : undefined}
            onDelete={canPost ? () => setDeleting(p) : undefined}
            onAppeal={
              canPost
                ? () => router.push(`/appeal?type=update&id=${p.id}&orgId=${orgId}`)
                : undefined
            }
            // The team deletes instead. Signed-out viewers have no account to
            // report from.
            onReport={
              !canPost && token
                ? () => router.push(`/report/post/${p.id}?orgId=${orgId}`)
                : undefined
            }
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
            <Text className="font-roboto-semibold text-control text-lhlAccent">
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
  orgId,
  token,
  orgName,
  orgPicture,
  onTogglePin,
  onDelete,
  onReport,
  onAppeal,
  busy,
}: {
  post: OrgPost;
  orgId: number;
  token: string | null;
  orgName: string;
  orgPicture: string | null;
  onTogglePin?: () => void;
  onDelete?: () => void;
  onReport?: () => void;
  onAppeal?: () => void;
  busy: boolean;
}) {
  const elevation = useElevation();
  const age = formatPostAge(post.created_at);
  return (
    <View
      className={`gap-[8px] rounded-[16px] border p-[12px] ${
        post.pinned ? 'border-lhlBrandTint bg-lhlBrandTint' : 'border-lhlBorderSoft bg-lhlSurface'
      } ${busy ? 'opacity-60' : ''}`}
      style={elevation.card}
    >
      {post.pinned ? (
        <Text className="font-roboto-semibold text-[11px] uppercase tracking-[0.5px] text-lhlAccent">
          Pinned
        </Text>
      ) : null}
      {/* Officers only: a member is never sent a hidden post, and the server
          leaves the state off a limited one (LOOP-402). */}
      {post.moderation_state && post.moderation_state !== 'visible' ? (
        <Text className="font-roboto-semibold text-[12px] text-lhlDestructiveRed">
          {post.moderation_state === 'limited'
            ? 'Live, but nobody was notified'
            : 'Not published: only officers can see this'}
        </Text>
      ) : null}
      {onAppeal && post.moderation_state && post.moderation_state !== 'visible' ? (
        <Pressable
          accessibilityRole="button"
          onPress={onAppeal}
          className="min-h-tap justify-center self-start"
        >
          <Text className="font-roboto-semibold text-control text-lhlAccent">Appeal</Text>
        </Pressable>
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

      {post.title ? (
        <Text className="font-roboto-semibold text-[16px] text-lhlInk">{post.title}</Text>
      ) : null}
      <Text selectable className="font-roboto text-[14px] leading-[20px] text-lhlInk">
        {post.body}
      </Text>
      {post.image_url ? <PostPhoto path={post.image_url} token={token} /> : null}
      {post.poll ? <PollCard post={post} orgId={orgId} token={token} /> : null}
      {post.event ? <PostEventRow event={post.event} /> : null}
      {post.file ? <PostFileRow file={post.file} token={token} /> : null}

      {onTogglePin || onDelete || onReport ? (
        <View className="flex-row justify-end gap-[20px]">
          {onTogglePin ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={post.pinned ? 'Unpin this update' : 'Pin this update to the top'}
              disabled={busy}
              onPress={onTogglePin}
              // 44x44 text buttons (app/lib/sizing.ts) instead of an 18pt label
              // padded with slop; "Pin" alone is only ~20 wide.
              className="min-h-tap min-w-tap items-center justify-center"
            >
              <Text className="font-roboto-semibold text-control text-lhlAccent">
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
              className="min-h-tap min-w-tap items-center justify-center"
            >
              <Text className="font-roboto-semibold text-control text-lhlDestructiveRed">
                Delete
              </Text>
            </Pressable>
          ) : null}
          {onReport ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Report this update"
              onPress={onReport}
              className="min-h-tap min-w-tap items-center justify-center"
            >
              <Text className="font-roboto text-control text-lhlSecondaryTextGrey">Report</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
