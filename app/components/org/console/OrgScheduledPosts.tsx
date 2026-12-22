// The console Overview's Scheduled list (LOOP-386).
//
// Posts written in the Post Update composer with a Schedule time sit here
// until the */15 cron publishes them. Each row is the post's title (or its
// first line when untitled), its type and when it goes out; tapping it opens
// the composer in edit mode (`/org/:id/post?postId=`), and Cancel deletes it
// after a confirm.
//
// WHERE: directly under Quick actions, because "Post update" is the entry that
// fills it -- the officer who just scheduled something finds it one block
// down. Above Needs attention, which is work other people created; this is
// the officer's own.
//
// HIDDEN WHEN EMPTY, unlike Needs attention's "You're all caught up". Most
// orgs never schedule anything, and a standing "Nothing scheduled" block
// would push the attention list down for nothing. Also hidden if the request
// fails (an older Worker answers 404): the composer and the Updates tab are
// unaffected, so there is nothing for the officer to retry here.
//
// A 409 ALREADY_PUBLISHED on cancel means the cron got there first. The list
// refetches (the row disappears) and the message says where the live post is
// now, rather than claiming a cancel that didn't happen.

import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import { IconTile } from '@/app/components/org/console/ConsoleUi';
import { describeError } from '@/app/components/org/console/OrgOfficersSection';
import {
  calendarDaysUntil,
  formatClock,
  monthDay,
  parseServerDate,
} from '@/app/components/org/console/eventTiming';
import { ApiError, api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import CalendarIcon from '@/assets/images/calendar.svg';
import ChevronRightIcon from '@/assets/images/chevron-right.svg';
import type { OrgPost, OrgPostType, OrgScheduledPostsResponse } from '@/shared/orgPosts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

/** Rejected by the automatic check (LOOP-402): it would go out unseen. */
const isHeld = (post: OrgPost) => post.moderation_state === 'hidden';

/** The composer's chip labels, so a row names the type the officer picked. */
export const POST_TYPE_LABELS: Record<OrgPostType, string> = {
  announcement: 'Announcement',
  reminder: 'Reminder',
  recap: 'Recap',
  poll: 'Poll',
};

/**
 * "Today · 6:00 PM", "Tomorrow · 9:00 AM", "Dec 12 · 6:00 PM". Relative words
 * only for the next two days: past that, a weekday alone is ambiguous across
 * a 60-day scheduling window.
 */
export function scheduledWhen(iso: string | null | undefined, now: Date): string {
  const at = parseServerDate(iso);
  if (!at) return 'Scheduled';
  const days = calendarDaysUntil(at, now);
  const day = days <= 0 ? 'Today' : days === 1 ? 'Tomorrow' : monthDay(at);
  return `${day} · ${formatClock(at)}`;
}

/** Title, else the body's first line -- what the officer will recognise. */
export function scheduledHeadline(post: Pick<OrgPost, 'title' | 'body'>): string {
  return post.title?.trim() || post.body.split('\n')[0].trim() || 'Untitled update';
}

export function useScheduledPosts(orgId: number, token: string | null, enabled: boolean) {
  return useQuery({
    queryKey: orgKeys.scheduledPosts(orgId),
    queryFn: () => api.get<OrgScheduledPostsResponse>(`/orgs/${orgId}/posts/scheduled`, { token }),
    enabled,
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 1,
  });
}

export default function OrgScheduledPosts({
  orgId,
  token,
  now,
}: {
  orgId: number;
  token: string | null;
  now: Date;
}) {
  const elevation = useElevation();
  const colors = useThemeColors();
  const router = useRouter();
  const queryClient = useQueryClient();
  const enabled = !!token && Number.isFinite(orgId);
  const scheduled = useScheduledPosts(orgId, token, enabled);
  const [cancelling, setCancelling] = useState<OrgPost | null>(null);
  const [error, setError] = useState<string | null>(null);

  const cancel = useMutation({
    mutationFn: (post: OrgPost) =>
      api.delete(`/orgs/${orgId}/posts/scheduled/${post.id}`, { token }),
    onMutate: () => setError(null),
    onSettled: () => queryClient.invalidateQueries({ queryKey: orgKeys.posts(orgId) }),
    onError: (err) =>
      setError(
        err instanceof ApiError && err.status === 409
          ? 'That update already went out. Delete it from the org page’s Updates tab.'
          : describeError(err, 'Couldn’t cancel that update. Try again.'),
      ),
  });

  const posts = scheduled.data?.posts ?? [];
  const total = scheduled.data?.total ?? 0;
  if (posts.length === 0 && !error) return null;

  return (
    <View className="gap-[12px]">
      <View className="flex-row items-center justify-between">
        <Text className="font-roboto-semibold text-[16px] text-lhlInk">Scheduled</Text>
        {total > 0 ? (
          <Text className="font-roboto-semibold text-[12px] text-lhlAccent">
            {total} update{total === 1 ? '' : 's'}
          </Text>
        ) : null}
      </View>
      {error ? (
        <Text className="font-roboto text-[12px] text-lhlDestructiveRed">{error}</Text>
      ) : null}
      {posts.length > 0 ? (
        <View
          className="overflow-hidden rounded-[16px] border border-lhlBorderSoft bg-lhlSurface"
          style={elevation.card}
        >
          {posts.map((post, i) => {
            const headline = scheduledHeadline(post);
            const subtitle = `${POST_TYPE_LABELS[post.type ?? 'announcement']} · ${scheduledWhen(
              post.publish_at,
              now,
            )}${isHeld(post) ? ' · Won’t be shown: edit it to try again' : ''}`;
            const busy = cancel.isPending && cancel.variables?.id === post.id;
            return (
              <View key={post.id} className={busy ? 'opacity-60' : ''}>
                {i > 0 ? <View className="h-px bg-lhlBorderSoft" /> : null}
                <View className="flex-row items-center gap-[12px] px-[16px] py-[12px]">
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Edit scheduled update: ${headline}. ${subtitle}`}
                    disabled={busy}
                    onPress={() => router.push(`/org/${orgId}/post?postId=${post.id}`)}
                    className="flex-1 flex-row items-center gap-[12px]"
                  >
                    <IconTile>
                      <CalendarIcon width={18} height={18} color={colors.accent} />
                    </IconTile>
                    <View className="flex-1 gap-[2px]">
                      <Text
                        numberOfLines={1}
                        className="font-roboto-semibold text-[16px] text-lhlInk"
                      >
                        {headline}
                      </Text>
                      <Text
                        numberOfLines={isHeld(post) ? 2 : 1}
                        className="font-roboto text-[14px] text-lhlSecondaryTextGrey"
                      >
                        {subtitle}
                      </Text>
                    </View>
                    <ChevronRightIcon width={18} height={19} color={colors.inkSecondary} />
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Cancel scheduled update: ${headline}`}
                    disabled={busy}
                    onPress={() => setCancelling(post)}
                    // A 44 box (app/lib/sizing.ts), not an 18pt label + slop.
                    className="min-h-tap min-w-tap items-center justify-center"
                  >
                    <Text className="font-roboto-semibold text-control text-lhlDestructiveRed">
                      Cancel
                    </Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
        </View>
      ) : null}

      <ProfileModal
        visible={cancelling !== null}
        title="Cancel this update?"
        body="It won’t be posted, and nobody is notified. This can’t be undone."
        onDismiss={() => setCancelling(null)}
        actions={
          <>
            <ModalAction label="Keep it" variant="outline" onPress={() => setCancelling(null)} />
            <ModalAction
              label="Cancel update"
              variant="destructive"
              onPress={() => {
                if (cancelling) cancel.mutate(cancelling);
                setCancelling(null);
              }}
            />
          </>
        }
      />
    </View>
  );
}
