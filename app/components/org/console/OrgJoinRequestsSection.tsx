// Requests segment of the console's People tab (LOOP-367).
//
// Figma: "Org Console · Join Requests" 10463:40658. A "Join method" row that
// opens How people join (app/(tabs)/(home,explore,orgs,profile)/org/[id]/join-settings.tsx), a Pending / History
// head, then one card per request: 44pt initials, name, major · year, when
// they asked, the screening answer in a recessed box, and Decline / Approve.
//
// Calls that are not obvious from the markup:
//
// 1. ONLY ADMINS DECIDE. Editors can read the queue (GET is team-wide) but
//    PATCH is admin-only (people decisions are admins', LOOP-359 brief), so
//    the buttons are gated on the route's can_manage. An editor sees the cards
//    and a line saying an admin approves.
//
// 2. HISTORY is the frame's "History" link: the head toggles between the
//    pending queue and the decided requests. The route takes one status per
//    call, so History is the approved and declined lists merged, newest
//    decision first. Decisions there are final — the route refuses to re-decide
//    (409 ALREADY_REVIEWED); an admin who approved by mistake removes the
//    member from People > Members instead.
//
// 3. AFTER A DECISION, joinRequestsAll(id) is dropped (it moves a row between
//    lists and changes the segment label's count), and so are overview(id) and
//    mineAttention(), which the "1 join request" rows elsewhere count from --
//    otherwise they still say 1 when you go back. An approval also drops
//    membershipsAll(id): the person is now a member.
//
// 4. The question shown above each answer is the org's CURRENT question —
//    requests do not store the question they answered. If an admin rewords it
//    mid-term, old answers sit under the new wording.
//
// 5. THE QUEUE IS REFETCHED EVERY TIME IT IS SHOWN. Requests are created by
//    OTHER people, so nothing on the officer's device ever invalidates this
//    list -- only their own approve/decline did. Meanwhile the "1 join
//    request" badge (OfficerSummaryCard, My Orgs, the Overview row) reads a
//    different cache entry, GET /orgs/:id/overview, which refetches whenever
//    it is stale. So the badge showed the new request and tapping it opened
//    this list straight from a cached empty answer: "No pending requests".
//    React Query on native has no window-focus signal to fix that on its own.
//    Hence refetchOnMount: 'always' (switching to the Requests segment mounts
//    this section) and a refetch when the console screen regains focus (Back
//    from Join method, or a notification reopening the same console). And a
//    refetch that is still running, or failed, is never shown as an empty
//    queue: that is a spinner or an error with Retry.

import { ConsoleButton, InitialsAvatar, Pill } from '@/app/components/org/console/ConsoleUi';
import { describeError } from '@/app/components/org/console/OrgOfficersSection';
import type {
  JoinRequest,
  JoinRequestsResponse,
  JoinSettings,
  JoinSettingsResponse,
} from '@/app/components/org/console/consoleTypes';
import { editedAgo, parseServerDate } from '@/app/components/org/console/eventTiming';
import { api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import ChevronRightIcon from '@/assets/images/chevron-right.svg';
import PeopleIcon from '@/assets/images/people.svg';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

/** "In-app request · 1 question" — the Join method row's summary line. */
export function joinMethodSummary(settings: JoinSettings | undefined): string {
  if (!settings) return '';
  if (!settings.accepting_members) return 'Not accepting new members';
  if (settings.join_method === 'open') return 'Open to everyone';
  if (settings.join_method === 'external') {
    return `External link · ${settings.join_url_type === 'website' ? 'Website' : 'Application form'}`;
  }
  return settings.join_question ? 'In-app request · 1 question' : 'In-app request · no question';
}

/** "Aerospace Eng · Sophomore", or the email when they skipped both. */
function requesterSubtitle(user: JoinRequest['user']): string {
  const parts = [user.major, user.year_classification].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : user.email;
}

/** "Yesterday", "2 days ago" — editedAgo, capitalized for the card's corner. */
function askedAgo(iso: string, now: Date): string {
  const date = parseServerDate(iso);
  if (!date) return '';
  const ago = editedAgo(date, now);
  return ago.charAt(0).toUpperCase() + ago.slice(1);
}

function RequestCard({
  request,
  question,
  canManage,
  busy,
  onDecide,
}: {
  request: JoinRequest;
  question: string | null;
  canManage: boolean;
  busy: boolean;
  onDecide: (status: 'approved' | 'declined') => void;
}) {
  const elevation = useElevation();
  const now = new Date();
  const decided = request.status !== 'pending';
  return (
    <View
      className="gap-[12px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface p-[16px]"
      style={elevation.card}
    >
      <View className="flex-row items-center gap-[12px]">
        <InitialsAvatar
          first={request.user.first_name}
          last={request.user.last_name}
          size={44}
          large
        />
        <View className="flex-1 gap-[2px]">
          <Text numberOfLines={1} className="font-roboto-semibold text-[16px] text-lhlInk">
            {request.user.first_name} {request.user.last_name}
          </Text>
          <Text numberOfLines={1} className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
            {requesterSubtitle(request.user)}
          </Text>
        </View>
        {decided ? (
          request.status === 'approved' ? (
            <Pill label="Approved" tone="sage" semibold />
          ) : (
            <Pill label="Declined" tone="neutral" semibold />
          )
        ) : (
          <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
            {askedAgo(request.created_at, now)}
          </Text>
        )}
      </View>

      {request.answer ? (
        <View className="gap-[4px] rounded-[8px] bg-lhlSurfaceGrey p-[12px]">
          {question ? (
            <Text className="font-roboto-semibold text-[12px] text-lhlSecondaryTextGrey">
              {question}
            </Text>
          ) : null}
          <Text className="font-roboto text-[14px] text-lhlInk">“{request.answer}”</Text>
        </View>
      ) : null}

      {!decided && canManage ? (
        <View className="flex-row gap-[8px]">
          <ConsoleButton
            label="Decline"
            disabled={busy}
            accessibilityLabel={`Decline ${request.user.first_name}`}
            onPress={() => onDecide('declined')}
          />
          <ConsoleButton
            label="Approve"
            variant="primary"
            disabled={busy}
            accessibilityLabel={`Approve ${request.user.first_name}`}
            onPress={() => onDecide('approved')}
          />
        </View>
      ) : null}
    </View>
  );
}

export default function OrgJoinRequestsSection({
  orgId,
  token,
}: {
  orgId: number;
  token: string | null;
}) {
  const elevation = useElevation();
  const colors = useThemeColors();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [view, setView] = useState<'pending' | 'history'>('pending');
  const [error, setError] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<number | null>(null);
  const enabled = !!token && Number.isFinite(orgId);

  const fetchStatus = (status: string) =>
    api.get<JoinRequestsResponse>(`/orgs/${orgId}/join-requests?status=${status}`, { token });

  // Same key and URL as OrgConsolePeopleTab's count query, so they share one
  // cache entry.
  const pending = useQuery({
    queryKey: orgKeys.joinRequests(orgId, 'pending'),
    queryFn: () => fetchStatus('pending'),
    enabled,
    // Note 5.
    refetchOnMount: 'always',
  });

  // Note 5. useFocusEffect also fires on the first focus, which the mount
  // fetch above already covers, so the first call is skipped.
  const focusedOnce = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (!focusedOnce.current) {
        focusedOnce.current = true;
        return;
      }
      if (enabled) queryClient.invalidateQueries({ queryKey: orgKeys.joinRequestsAll(orgId) });
    }, [enabled, orgId, queryClient]),
  );
  const approved = useQuery({
    queryKey: orgKeys.joinRequests(orgId, 'approved'),
    queryFn: () => fetchStatus('approved'),
    enabled: enabled && view === 'history',
  });
  const declined = useQuery({
    queryKey: orgKeys.joinRequests(orgId, 'declined'),
    queryFn: () => fetchStatus('declined'),
    enabled: enabled && view === 'history',
  });
  const settings = useQuery({
    queryKey: orgKeys.joinSettings(orgId),
    queryFn: () => api.get<JoinSettingsResponse>(`/orgs/${orgId}/join-settings`, { token }),
    enabled,
  });

  const canManage = pending.data?.can_manage ?? false;

  // Note 3.
  const refreshCounts = () => {
    queryClient.invalidateQueries({ queryKey: orgKeys.joinRequestsAll(orgId) });
    queryClient.invalidateQueries({ queryKey: orgKeys.overview(orgId) });
    queryClient.invalidateQueries({ queryKey: orgKeys.mineAttention() });
  };

  const decide = useMutation({
    mutationFn: ({ id, status }: { id: number; status: 'approved' | 'declined' }) =>
      api.patch(`/orgs/${orgId}/join-requests/${id}`, { token, body: { status } }),
    onMutate: ({ id }) => {
      setError(null);
      setDeciding(id);
    },
    onSuccess: (_data, { status }) => {
      refreshCounts();
      if (status === 'approved') {
        queryClient.invalidateQueries({ queryKey: orgKeys.membershipsAll(orgId) });
      }
    },
    onError: (err) => {
      setError(describeError(err, 'Could not save that decision.'));
      // A 409 ALREADY_REVIEWED means another admin got there first; refresh.
      refreshCounts();
    },
    onSettled: () => setDeciding(null),
  });

  // Note 2.
  const history = [...(approved.data?.requests ?? []), ...(declined.data?.requests ?? [])].sort(
    (a, b) => (b.reviewed_at ?? '').localeCompare(a.reviewed_at ?? ''),
  );
  const list = view === 'pending' ? (pending.data?.requests ?? []) : history;
  // Note 5: an empty answer still being refetched -- or paused, waiting for
  // the network or for the app to come back to the foreground -- is not
  // "no requests" yet. (In React Query v5 a paused fetch is neither isLoading
  // nor isFetching.)
  const unsettled = (q: { isFetching: boolean; fetchStatus: string }) =>
    q.isFetching || q.fetchStatus === 'paused';
  const loading =
    view === 'pending'
      ? pending.isLoading || (unsettled(pending) && list.length === 0)
      : approved.isLoading ||
        declined.isLoading ||
        ((unsettled(approved) || unsettled(declined)) && list.length === 0);
  // Note 5: a failed fetch used to fall through to the empty state.
  const loadFailed = view === 'pending' ? pending.isError : approved.isError || declined.isError;
  const loadError = view === 'pending' ? pending.error : (approved.error ?? declined.error);
  const retryLoad = () => {
    if (view === 'pending') pending.refetch();
    else {
      approved.refetch();
      declined.refetch();
    }
  };
  const question = settings.data?.settings.join_question ?? null;

  return (
    <View className="gap-[24px]">
      {/* Join method row (10463:40698) */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Join method"
        accessibilityHint="Opens how people join"
        onPress={() => router.push(`/org/${orgId}/join-settings`)}
        className="flex-row items-center gap-[12px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface px-[16px] py-[12px]"
        style={elevation.card}
      >
        <View className="h-[40px] w-[40px] items-center justify-center rounded-[8px] bg-lhlBrandTint">
          <PeopleIcon width={20} height={20} color={colors.accent} />
        </View>
        <View className="flex-1 gap-[2px]">
          <Text className="font-roboto-semibold text-[16px] text-lhlInk">Join method</Text>
          <Text numberOfLines={1} className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
            {joinMethodSummary(settings.data?.settings) || ' '}
          </Text>
        </View>
        <ChevronRightIcon width={18} height={19} color={colors.ink} />
      </Pressable>

      <View className="gap-[24px]">
        <View className="flex-row items-center justify-between">
          <Text className="font-roboto-semibold text-[16px] text-lhlInk">
            {view === 'pending' ? 'Pending' : 'History'}
          </Text>
          {/* 44 box (app/lib/sizing.ts); -my keeps the heading row's height. */}
          <Pressable
            accessibilityRole="button"
            onPress={() => setView(view === 'pending' ? 'history' : 'pending')}
            className="-my-[12px] min-h-tap min-w-tap items-end justify-center"
          >
            <Text className="font-roboto text-control text-lhlAccent">
              {view === 'pending' ? 'History' : 'Pending'}
            </Text>
          </Pressable>
        </View>

        {error ? (
          <Text className="font-roboto -mt-[12px] text-center text-[12px] text-lhlDestructiveRed">
            {error}
          </Text>
        ) : null}
        {!canManage && view === 'pending' && list.length > 0 ? (
          <Text className="font-roboto -mt-[12px] text-[12px] text-lhlSecondaryTextGrey">
            An admin approves or declines requests.
          </Text>
        ) : null}

        {loading ? (
          <ActivityIndicator color={colors.brand} />
        ) : loadFailed && list.length === 0 ? (
          <View
            className="items-center rounded-[16px] border border-lhlBorderSoft bg-lhlSurface px-[16px] py-[24px]"
            style={elevation.card}
          >
            <Text className="font-roboto-semibold text-center text-[16px] text-lhlInk">
              {describeError(loadError, 'Could not load requests.')}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={retryLoad}
              className="mt-[8px] min-h-tap justify-center"
            >
              <Text className="font-roboto text-control text-lhlAccent">Try again</Text>
            </Pressable>
          </View>
        ) : list.length === 0 ? (
          <View
            className="items-center rounded-[16px] border border-lhlBorderSoft bg-lhlSurface px-[16px] py-[24px]"
            style={elevation.card}
          >
            <Text className="font-roboto-semibold text-center text-[16px] text-lhlInk">
              {view === 'pending' ? 'No pending requests' : 'No decisions yet'}
            </Text>
            <Text className="font-roboto mt-[4px] text-center text-[14px] text-lhlSecondaryTextGrey">
              {view === 'pending'
                ? 'New requests to join show up here.'
                : 'Requests you approve or decline are kept here.'}
            </Text>
          </View>
        ) : (
          <View className="gap-[12px]">
            {list.map((request) => (
              <RequestCard
                key={request.id}
                request={request}
                question={question}
                canManage={canManage}
                busy={deciding === request.id}
                onDecide={(status) => decide.mutate({ id: request.id, status })}
              />
            ))}
          </View>
        )}
      </View>
    </View>
  );
}
