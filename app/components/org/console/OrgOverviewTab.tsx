// Overview tab of the org console (LOOP-361).
//
// Figma: "Console · Overview" 10463:40135 (and the sticky prototype
// 10463:35448, whose first body panel is the same screen). Three blocks, 24pt
// apart: the next-event card, six quick actions in two rows of three, and a
// Needs attention list.
//
// THE NEXT-EVENT CARD reads GET /orgs/:orgId/events?tab=upcoming — the same
// query and cache entry the Events tab's Upcoming segment uses, so opening
// either tab warms the other. Upcoming is ordered start ASC server-side, so the
// first non-cancelled row is the next event. The frame's eyebrow says
// "TONIGHT"; the card says TOMORROW or the weekday when the next event is
// further out rather than pretending every event is tonight.
//
// NEEDS ATTENTION is GET /orgs/:orgId/overview's `attention` rows (LOOP-381),
// in the server's order: join requests (admins only -- editors get none),
// point requests, feedback forms not sent (events that ended in the last 14
// days, had check-ins, and have no form saved or sent), and insights ready
// (the latest event that ended in the last 7 days with check-ins). The server
// leaves out kinds with nothing to do, because a row that always read zero
// would teach officers to ignore the list. Each row opens where the work is:
// People > Requests, Point Requests, the newest unsent Feedback Form, and
// Insights scoped to that event.
//
// QUICK ACTIONS: Post update -> the Post Update composer (LOOP-377); New event -> the create wizard; Check-in -> the next event's
// check-in screen; Export roster -> the Export Roster screen; Feedback -> the Feedback Form of
// the latest past event (overview's latest_past_event, LOOP-375), or the
// Events tab when there is none; Upload files -> the Files tab.
//
// SCHEDULED (LOOP-386) sits between Quick actions and Needs attention, and
// only when something is scheduled; see OrgScheduledPosts.tsx.

import {
  ConsoleButton,
  IconTile,
  Pill,
  type Segment,
} from '@/app/components/org/console/ConsoleUi';
import {
  withoutCancelled,
  type OrgEvent,
  type OrgEventsResponse,
} from '@/app/components/org/console/consoleTypes';
import {
  countdown,
  editedAgo,
  eventEyebrow,
  parseServerDate,
  waitingSince,
} from '@/app/components/org/console/eventTiming';
import OrgScheduledPosts from '@/app/components/org/console/OrgScheduledPosts';
import { useMessageGoing } from '@/app/components/org/console/useMessageGoing';
import { api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import AddEventIcon from '@/assets/images/add-event.svg';
import AnalyticsIcon from '@/assets/images/analytics.svg';
import BellOutlineIcon from '@/assets/images/bell-outline.svg';
import CheckmarkIcon from '@/assets/images/checkmark.svg';
import ChevronRightIcon from '@/assets/images/chevron-right.svg';
import ImagePlusIcon from '@/assets/images/image-plus.svg';
import MapIcon from '@/assets/images/map.svg';
import PeopleIcon from '@/assets/images/people.svg';
import ScanIcon from '@/assets/images/scan.svg';
import SheetIcon from '@/assets/images/sheet.svg';
import UploadIcon from '@/assets/images/upload.svg';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

/** Console tab keys the Overview can send the officer to. */
export type OverviewDestination =
  | { tab: 'events' }
  | { tab: 'people'; segment?: 'members' | 'officers' | 'requests' }
  | { tab: 'insights'; eventId?: number }
  | { tab: 'files' };

type AttentionKind = 'join_requests' | 'point_requests' | 'feedback_not_sent' | 'insights_ready';

/** GET /orgs/:orgId/overview (LOOP-381), the parts this tab reads. */
interface OverviewResponse {
  feedback_not_sent: {
    count: number;
    events: { id: number; title: string; start_datetime: string | null; ended_at: string }[];
  };
  latest_past_event: {
    id: number;
    title: string;
    checkin_count: number;
    rsvp_count: number;
    /** Percent of going RSVPs who checked in. */
    show_rate: number;
  } | null;
  attention: {
    kind: AttentionKind;
    count: number;
    oldest_at: string | null;
    event: { id: number; title: string; start_datetime: string | null } | null;
  }[];
}

/** How often the countdown re-renders. Minutes are the smallest unit it shows. */
const TICK_MS = 30_000;

export default function OrgOverviewTab({
  orgId,
  token,
  onNavigate,
}: {
  orgId: number;
  token: string | null;
  onNavigate: (destination: OverviewDestination) => void;
}) {
  const elevation = useElevation();
  const colors = useThemeColors();
  const router = useRouter();
  const enabled = !!token && Number.isFinite(orgId);
  const message = useMessageGoing(orgId);

  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const upcoming = useQuery({
    queryKey: orgKeys.events(orgId, { tab: 'upcoming' }),
    queryFn: () => api.get<OrgEventsResponse>(`/orgs/${orgId}/events?tab=upcoming`, { token }),
    enabled,
  });

  // LOOP-381's endpoint; only the fields this tab reads are typed here.
  const overview = useQuery({
    queryKey: orgKeys.overview(orgId),
    queryFn: () => api.get<OverviewResponse>(`/orgs/${orgId}/overview`, { token }),
    enabled,
  });
  const latestPast = overview.data?.latest_past_event ?? null;
  const unsentFeedback = overview.data?.feedback_not_sent;
  const openFeedback = (eventId: number) => router.push(`/org/${orgId}/feedback/${eventId}`);

  const next = withoutCancelled(upcoming.data?.events ?? []).find((e) => !!e.start_datetime);

  const openCheckin = (event: OrgEvent) => router.push(`/org/${orgId}/checkin/${event.id}`);

  const quickActions: (Segment<string> & { icon: React.ReactNode; onPress: () => void })[] = [
    {
      key: 'post',
      label: 'Post update',
      icon: <BellOutlineIcon width={17} height={17} color={colors.accent} />,
      onPress: () => router.push(`/org/${orgId}/post`),
    },
    {
      key: 'new',
      label: 'New event',
      icon: <AddEventIcon width={16} height={16} color={colors.accent} />,
      onPress: () => router.push('/(tabs)/create'),
    },
    {
      key: 'checkin',
      label: 'Check-in',
      icon: <CheckmarkIcon width={16} height={16} color={colors.accent} />,
      // With nothing scheduled there is nobody to check in; the Events tab is
      // where the officer goes to fix that.
      onPress: () => (next ? openCheckin(next) : onNavigate({ tab: 'events' })),
    },
    {
      key: 'roster',
      label: 'Export roster',
      icon: <SheetIcon width={18} height={18} color={colors.accent} />,
      onPress: () => router.push(`/org/${orgId}/export`),
    },
    {
      key: 'feedback',
      label: 'Feedback',
      icon: <AnalyticsIcon width={16} height={16} color={colors.accent} />,
      onPress: () => (latestPast ? openFeedback(latestPast.id) : onNavigate({ tab: 'events' })),
    },
    {
      key: 'files',
      label: 'Upload files',
      icon: <UploadIcon width={16} height={16} color={colors.accent} />,
      onPress: () => onNavigate({ tab: 'files' }),
    },
  ];

  const waiting = (iso: string | null) => {
    const at = parseServerDate(iso);
    return at ? `Oldest waiting ${waitingSince(at, now)}` : 'Waiting for review';
  };
  const attention = (overview.data?.attention ?? []).map((row) => {
    const plural = row.count === 1 ? '' : 's';
    switch (row.kind) {
      case 'join_requests':
        return {
          key: row.kind,
          title: `${row.count} join request${plural}`,
          subtitle: waiting(row.oldest_at),
          count: row.count,
          icon: <PeopleIcon width={20} height={20} color={colors.accent} />,
          onPress: () => onNavigate({ tab: 'people', segment: 'requests' }),
        };
      case 'point_requests':
        return {
          key: row.kind,
          title: `${row.count} point request${plural}`,
          subtitle: waiting(row.oldest_at),
          count: row.count,
          icon: <ImagePlusIcon width={20} height={20} color={colors.accent} />,
          onPress: () => router.push(`/org/${orgId}/point-requests`),
        };
      case 'feedback_not_sent': {
        // The row's event is the most recent unsent one; its ended_at lives
        // on feedback_not_sent.events.
        const ended = parseServerDate(
          unsentFeedback?.events.find((e) => e.id === row.event?.id)?.ended_at,
        );
        return {
          key: row.kind,
          title:
            row.count === 1 ? 'Feedback form not sent' : `${row.count} feedback forms not sent`,
          subtitle: `${row.event?.title ?? 'Your last event'}${ended ? ` ended ${editedAgo(ended, now)}` : ''}`,
          count: row.count,
          icon: <AnalyticsIcon width={20} height={20} color={colors.accent} />,
          onPress: () => (row.event ? openFeedback(row.event.id) : onNavigate({ tab: 'events' })),
        };
      }
      case 'insights_ready': {
        // "112 showed up · 72% of RSVPs" -- the frame's line, from
        // latest_past_event when it is the same event (it is the same rule).
        const past = latestPast && latestPast.id === row.event?.id ? latestPast : null;
        return {
          key: row.kind,
          title: `${row.event?.title ?? 'Your last event'} insights ready`,
          subtitle: past
            ? `${past.checkin_count} showed up${past.rsvp_count > 0 ? ` · ${Math.round(past.show_rate)}% of RSVPs` : ''}`
            : 'See who came and how they found it',
          count: row.count,
          icon: <AnalyticsIcon width={20} height={20} color={colors.accent} />,
          onPress: () => onNavigate({ tab: 'insights', eventId: row.event?.id }),
        };
      }
    }
  });

  return (
    <View className="gap-[24px]">
      {/* --- Next event card (Figma "Tonight card", 10463:35484) --- */}
      {/* The console's one elevation.featured card. Its loading and empty
          states take the same depth so the slot doesn't change on load. */}
      {upcoming.isLoading ? (
        <View
          className="items-center rounded-[16px] border border-lhlBorderSoft bg-lhlSurfaceRaised p-[16px]"
          style={elevation.featured}
        >
          <ActivityIndicator color={colors.brand} />
        </View>
      ) : next ? (
        <NextEventCard
          event={next}
          now={now}
          onCheckin={() => openCheckin(next)}
          onMessage={() => message.open(next)}
        />
      ) : (
        <View
          className="gap-[16px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurfaceRaised p-[16px]"
          style={elevation.featured}
        >
          <View className="gap-[4px]">
            <Text className="font-roboto-semibold text-[20px] text-lhlInk">Nothing scheduled</Text>
            <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
              Your next event will show up here with its RSVPs and check-in.
            </Text>
          </View>
          <View className="flex-row">
            <ConsoleButton
              label="Create event"
              variant="primary"
              onPress={() => router.push('/(tabs)/create')}
            />
          </View>
        </View>
      )}

      {/* --- Quick actions (10463:35507): two rows of three, 12pt gaps --- */}
      <View className="gap-[12px]">
        <Text className="font-roboto-semibold text-[16px] text-lhlInk">Quick actions</Text>
        {[quickActions.slice(0, 3), quickActions.slice(3)].map((row, i) => (
          <View key={i} className="flex-row gap-[12px]">
            {row.map((action) => (
              <Pressable
                key={action.key}
                accessibilityRole="button"
                accessibilityLabel={action.label}
                onPress={action.onPress}
                className="flex-1 items-center gap-[8px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface px-[8px] py-[12px]"
                style={elevation.card}
              >
                <IconTile>{action.icon}</IconTile>
                <Text numberOfLines={1} className="font-roboto text-[14px] text-lhlInk">
                  {action.label}
                </Text>
              </Pressable>
            ))}
          </View>
        ))}
      </View>

      <OrgScheduledPosts orgId={orgId} token={token} now={now} />

      {/* --- Needs attention (10463:35539) --- */}
      <View className="gap-[12px]">
        <View className="flex-row items-center justify-between">
          <Text className="font-roboto-semibold text-[16px] text-lhlInk">Needs attention</Text>
          {attention.length > 0 ? (
            <Text className="font-roboto-semibold text-[12px] text-lhlAccent">
              {attention.length} item{attention.length === 1 ? '' : 's'}
            </Text>
          ) : null}
        </View>
        <View
          className="overflow-hidden rounded-[16px] border border-lhlBorderSoft bg-lhlSurface"
          style={elevation.card}
        >
          {attention.length === 0 ? (
            <Text className="font-roboto px-[16px] py-[12px] text-[14px] text-lhlSecondaryTextGrey">
              You’re all caught up.
            </Text>
          ) : (
            attention.map((row, i) => (
              <View key={row.key}>
                {i > 0 ? <View className="h-px bg-lhlBorderSoft" /> : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${row.title}. ${row.subtitle}`}
                  onPress={row.onPress}
                  className="flex-row items-center gap-[12px] px-[16px] py-[12px]"
                >
                  <IconTile>{row.icon}</IconTile>
                  <View className="flex-1 gap-[2px]">
                    <Text
                      numberOfLines={1}
                      className="font-roboto-semibold text-[16px] text-lhlInk"
                    >
                      {row.title}
                    </Text>
                    <Text
                      numberOfLines={1}
                      className="font-roboto text-[14px] text-lhlSecondaryTextGrey"
                    >
                      {row.subtitle}
                    </Text>
                  </View>
                  <Pill label={String(row.count)} tone="brand" />
                  <ChevronRightIcon width={18} height={19} color={colors.inkSecondary} />
                </Pressable>
              </View>
            ))
          )}
        </View>
      </View>
    </View>
  );
}

/**
 * "34 going · 11 maybe · 60 capacity" — capacity only when the event has one
 * (null means no limit, LOOP-360), maybe only when anyone said maybe.
 */
export function rsvpSummary(event: Pick<OrgEvent, 'rsvp_count' | 'maybe_count' | 'capacity'>) {
  const rest = [
    event.maybe_count > 0 ? `${event.maybe_count} maybe` : null,
    event.capacity ? `${event.capacity} capacity` : null,
  ].filter(Boolean);
  return { going: `${event.rsvp_count} going`, rest: rest.join(' · ') };
}

function NextEventCard({
  event,
  now,
  onCheckin,
  onMessage,
}: {
  event: OrgEvent;
  now: Date;
  onCheckin: () => void;
  onMessage: () => void;
}) {
  const elevation = useElevation();
  const colors = useThemeColors();
  const start = parseServerDate(event.start_datetime) ?? now;
  const end = parseServerDate(event.end_datetime);
  const location = event.location_short ?? event.location_full;
  const { going, rest } = rsvpSummary(event);

  return (
    <View
      className="gap-[16px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurfaceRaised p-[16px]"
      style={elevation.featured}
    >
      <View className="flex-row items-center justify-between">
        <Text className="font-roboto-semibold text-[12px] text-lhlAccent">
          {eventEyebrow(start, now)}
        </Text>
        <Pill label={countdown(start, end, now)} tone="tint" />
      </View>

      <View className="gap-[4px]">
        <Text numberOfLines={2} className="font-roboto-semibold text-[20px] text-lhlInk">
          {event.title}
        </Text>
        {location ? (
          <View className="flex-row items-center gap-[6px]">
            <MapIcon width={16} height={16} color={colors.inkSecondary} />
            <Text
              numberOfLines={1}
              className="font-roboto flex-1 text-[14px] text-lhlSecondaryTextGrey"
            >
              {location}
            </Text>
          </View>
        ) : null}
      </View>

      <View className="flex-row items-center gap-[6px]">
        <PeopleIcon width={20} height={20} color={colors.accent} />
        <Text className="font-roboto-semibold text-[16px] text-lhlInk">{going}</Text>
        {rest ? (
          <>
            <Text className="font-roboto text-[16px] text-lhlSecondaryTextGrey">·</Text>
            <Text
              numberOfLines={1}
              className="font-roboto shrink text-[16px] text-lhlSecondaryTextGrey"
            >
              {rest}
            </Text>
          </>
        ) : null}
      </View>

      <View className="flex-row gap-[8px]">
        <ConsoleButton
          label="Open check-in"
          variant="primary"
          icon={<ScanIcon width={18} height={18} color="#FFFFFF" />}
          onPress={onCheckin}
        />
        <ConsoleButton
          label="Message going"
          grow={false}
          widthClass="w-[125px]"
          onPress={onMessage}
        />
      </View>
    </View>
  );
}
