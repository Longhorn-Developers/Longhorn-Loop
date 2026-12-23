// My Orgs → Manage mode (LOOP-381 client, parent LOOP-359).
//
// Figma: "Orgs · My Orgs — Manage mode (officer)" 10463:39093. Under the
// Member / Manage · N switch, 24pt apart: "Needs your attention" with an
// "N to do" pill over a grouped card of 61pt rows (36pt org logo, 16pt
// SemiBold title over a 13pt "AIAA · oldest 3 days ago", chevron); "Recent
// updates" in the same card shape with the time at the right; and "Your
// organizations" with a "+ Register new org" pill over one 126pt manage card
// per org (44pt logo, name + role pill, the next event line, then a 36pt
// "Open console" and a 90pt "Post").
//
// Everything reads ONE request, GET /orgs/mine/attention, which already
// aggregates across every team the viewer is on (join requests only where
// they are an admin). The rows are the server's, in its order, so this and
// the console Overview's Needs attention can never disagree.
//
// REMINDERS. The frame's "Check-in opens at 5:30 PM" and "... is still a
// draft" rows are the response's `reminders` (lib/orgAttention.ts REMINDERS),
// drawn in the same card after the to-dos. They are NOT in the "N to do" pill:
// that counts the server's four attention kinds, the same number as the
// Member / Manage · N switch, and neither a check-in opening nor an unfinished
// draft is someone waiting on a decision. The draft is an EVENT draft -- posts
// have no draft state (published or scheduled), so "Post update" drafts
// can't exist. `reminders` is absent from an older Worker; no rows then.

import { ConsoleButton, Pill } from '@/app/components/org/console/ConsoleUi';
import {
  calendarDaysUntil,
  editedAgo,
  formatClock,
  monthDay,
  parseServerDate,
} from '@/app/components/org/console/eventTiming';
import { OrgLogo } from '@/app/components/orgs/OrgsUi';
import { api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import { useThemeColors } from '@/app/lib/themeColors';
import ChevronRightIcon from '@/assets/images/chevron-right.svg';
import { useQuery } from '@tanstack/react-query';
import { useRouter, type Href } from 'expo-router';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

type OrgRef = { id: number; name: string; profile_picture: string | null };
type EventRef = { id: number; title: string; start_datetime: string | null };

export type AttentionKind =
  'join_requests' | 'point_requests' | 'feedback_not_sent' | 'insights_ready';

/**
 * The org is `org.id`. This route sends no `org_id` (the console's own
 * /overview rows do); reading one opened /org/undefined from every row.
 */
export interface AttentionRow {
  kind: AttentionKind;
  count: number;
  oldest_at: string | null;
  event: EventRef | null;
  org: OrgRef;
}

type RecentUpdate =
  | { kind: 'join'; at: string; org: OrgRef; user: { first_name: string; last_name: string } }
  | {
      kind: 'feedback_score';
      at: string;
      org: OrgRef;
      event: EventRef;
      average_rating: number;
      response_count: number;
    }
  | { kind: 'rsvp_milestone'; at: string; org: OrgRef; event: EventRef; milestone: number };

/** GET /orgs/mine/attention (LOOP-381). */
export interface MineAttentionResponse {
  counts: Record<AttentionKind | 'total', number>;
  attention: AttentionRow[];
  recent_updates: RecentUpdate[];
  organizations: (OrgRef & {
    role: 'admin' | 'editor';
    next_event: (EventRef & { rsvp_count: number }) | null;
  })[];
  /** Absent from a Worker older than the reminders (see the header). */
  reminders?: Reminder[];
}

export type Reminder =
  | {
      kind: 'checkin_opens';
      org: OrgRef;
      event: EventRef;
      opens_at: string;
      closes_at: string;
      is_open: boolean;
      paused: boolean;
    }
  | { kind: 'draft'; org: OrgRef; count: number; event: EventRef };

/** Title, subtitle and destination for one reminder row. */
export function describeReminder(
  r: Reminder,
  now: Date,
): { title: string; subtitle: string; href: Href } {
  const title = r.event.title.trim() || 'Untitled event';
  if (r.kind === 'checkin_opens') {
    const opens = parseServerDate(r.opens_at);
    let heading: string;
    if (r.is_open) heading = 'Check-in is open';
    else if (r.paused) heading = 'Check-in is paused';
    else if (!opens) heading = 'Check-in opens soon';
    else {
      // The horizon is 12 hours, so "tomorrow" is the only other day it can be.
      const day = calendarDaysUntil(opens, now) === 0 ? '' : 'tomorrow ';
      heading = `Check-in opens ${day}at ${formatClock(opens)}`;
    }
    return {
      title: heading,
      subtitle: `${r.org.name} · ${title}`,
      href: `/org/${r.org.id}/checkin/${r.event.id}`,
    };
  }
  return {
    title: r.count === 1 ? `${title} is still a draft` : `${r.count} event drafts not published`,
    subtitle: r.count === 1 ? r.org.name : `${r.org.name} · latest: ${title}`,
    href: `/org/${r.org.id}?tab=events&segment=drafts`,
  };
}

/** The shared query: MyOrgsPanel reads it for the switch's count and the nudge. */
export function useMineAttention(token: string | null) {
  return useQuery({
    queryKey: orgKeys.mineAttention(),
    queryFn: () => api.get<MineAttentionResponse>('/orgs/mine/attention', { token }),
    enabled: !!token,
    // An older deployed Worker 404s this route; the switch then just hides.
    retry: false,
  });
}

/** "1h", "Yesterday", "3 days", "Nov 21" -- the right-hand time on a recent update. */
function shortAgo(iso: string, now: Date): string {
  const at = parseServerDate(iso);
  if (!at) return '';
  const ago = editedAgo(at, now);
  if (ago === 'yesterday') return 'Yesterday';
  return ago.replace(/ ago$/, '');
}

/** "oldest 3 days ago" / "oldest yesterday". */
function oldest(iso: string | null, now: Date): string | null {
  const at = parseServerDate(iso);
  return at ? `oldest ${editedAgo(at, now)}` : null;
}

/** Title, subtitle and destination for one attention row. */
export function describeAttention(row: AttentionRow, now: Date) {
  const plural = row.count === 1 ? '' : 's';
  const withOrg = (rest: string | null) => [row.org.name, rest].filter(Boolean).join(' · ');
  switch (row.kind) {
    case 'join_requests':
      return {
        title: `${row.count} join request${plural}`,
        subtitle: withOrg(oldest(row.oldest_at, now)),
        href: `/org/${row.org.id}?tab=people&segment=requests`,
      };
    case 'point_requests':
      return {
        title: `${row.count} point review${plural}`,
        subtitle: withOrg(oldest(row.oldest_at, now)),
        href: `/org/${row.org.id}/point-requests`,
      };
    case 'feedback_not_sent':
      return {
        title: row.count === 1 ? 'Feedback form not sent' : `${row.count} feedback forms not sent`,
        subtitle: withOrg(row.event?.title ?? null),
        href: row.event
          ? `/org/${row.org.id}/feedback/${row.event.id}`
          : `/org/${row.org.id}?tab=events&segment=past`,
      };
    case 'insights_ready':
      return {
        title: `${row.event?.title ?? 'Your last event'} insights ready`,
        subtitle: withOrg('see who came'),
        href: `/org/${row.org.id}?tab=insights${row.event ? `&event=${row.event.id}` : ''}`,
      };
  }
}

function describeUpdate(update: RecentUpdate): { title: string; subtitle: string } {
  switch (update.kind) {
    case 'join':
      return {
        title: `${update.user.first_name} ${update.user.last_name} joined`,
        subtitle: update.org.name,
      };
    case 'feedback_score':
      return {
        title: `${update.event.title} scored ${update.average_rating.toFixed(1)}`,
        subtitle: `${update.org.name} · ${update.response_count} response${update.response_count === 1 ? '' : 's'}`,
      };
    case 'rsvp_milestone':
      return {
        title: `${update.event.title}: ${update.milestone} RSVPs`,
        subtitle: update.org.name,
      };
  }
}

/** "Tonight · 6:00 PM · 34 going", "Game Night · Fri 7:00 PM · 18 going". */
function nextEventLine(
  event: MineAttentionResponse['organizations'][number]['next_event'],
  now: Date,
): string {
  if (!event) return 'Nothing scheduled';
  const start = parseServerDate(event.start_datetime);
  const going = `${event.rsvp_count} going`;
  if (!start) return `${event.title} · ${going}`;
  const days = calendarDaysUntil(start, now);
  if (days === 0) {
    return `${start.getHours() >= 17 ? 'Tonight' : 'Today'} · ${formatClock(start)} · ${going}`;
  }
  const day = days < 7 ? start.toLocaleDateString([], { weekday: 'short' }) : monthDay(start);
  return `${event.title} · ${day} ${formatClock(start)} · ${going}`;
}

/** A 61pt grouped row (10463:39116): 16 inset, 36pt logo, 12 to the text. */
function GroupRow({
  org,
  title,
  subtitle,
  right,
  onPress,
}: {
  org: OrgRef;
  title: string;
  subtitle: string;
  right: React.ReactNode;
  onPress?: () => void;
}) {
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={`${title}. ${subtitle}`}
      disabled={!onPress}
      onPress={onPress}
      className="min-h-[61px] flex-row items-center gap-[12px] px-[16px]"
    >
      <OrgLogo name={org.name} uri={org.profile_picture} size={36} radius={8} />
      <View className="flex-1 gap-[2px]">
        <Text
          numberOfLines={1}
          className="font-roboto-semibold text-[16px] leading-[19px] text-lhlInk"
        >
          {title}
        </Text>
        <Text
          numberOfLines={1}
          className="font-roboto text-[13px] leading-[16px] text-lhlSecondaryTextGrey"
        >
          {subtitle}
        </Text>
      </View>
      {right}
    </Pressable>
  );
}

function Group({ children }: { children: React.ReactNode[] }) {
  const elevation = useElevation();
  return (
    // The rows inside share this one card's shadow; they get none of their own.
    <View
      className="overflow-hidden rounded-[16px] border border-lhlBorderSoft bg-lhlSurface"
      style={elevation.card}
    >
      {children.map((child, i) => (
        <View key={i}>
          {i > 0 ? <View className="h-px bg-lhlBorderSoft" /> : null}
          {child}
        </View>
      ))}
    </View>
  );
}

function Head({ title, right }: { title: string; right?: React.ReactNode }) {
  return (
    <View className="min-h-[22px] flex-row items-center justify-between gap-[8px]">
      <Text
        accessibilityRole="header"
        numberOfLines={1}
        className="font-roboto-semibold shrink text-[16px] leading-[19px] text-lhlInk"
      >
        {title}
      </Text>
      {right}
    </View>
  );
}

export default function ManageOrgsPanel({ token }: { token: string | null }) {
  const elevation = useElevation();
  const colors = useThemeColors();
  const router = useRouter();
  const query = useMineAttention(token);
  // Once per mount: "3 days ago" does not need a ticking clock.
  const [now] = useState(() => new Date());
  const data = query.data;

  if (query.isLoading) return <ActivityIndicator className="mt-[16px]" color={colors.brand} />;
  if (!data) {
    return (
      <Text className="font-roboto mx-[20px] text-center text-[14px] text-lhlSecondaryTextGrey">
        Couldn’t load your orgs’ to-dos. Try again in a moment.
      </Text>
    );
  }

  const todo = data.attention.length;
  const reminders = data.reminders ?? [];

  return (
    <View className="gap-[24px] px-[20px]">
      <View className="gap-[12px]">
        <Head
          title="Needs your attention"
          right={todo > 0 ? <Pill label={`${todo} to do`} tone="tint" /> : undefined}
        />
        {todo === 0 && reminders.length === 0 ? (
          <View
            className="rounded-[16px] border border-lhlBorderSoft bg-lhlSurface px-[16px] py-[12px]"
            style={elevation.card}
          >
            <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
              You’re all caught up.
            </Text>
          </View>
        ) : (
          <Group>
            {[
              ...data.attention.map((row) => {
                const d = describeAttention(row, now);
                return (
                  <GroupRow
                    key={`${row.kind}-${row.org.id}`}
                    org={row.org}
                    title={d.title}
                    subtitle={d.subtitle}
                    onPress={() => router.push(d.href)}
                    right={<ChevronRightIcon width={18} height={18} color={colors.inkSecondary} />}
                  />
                );
              }),
              ...reminders.map((r) => {
                const d = describeReminder(r, now);
                return (
                  <GroupRow
                    key={`${r.kind}-${r.org.id}-${r.event.id}`}
                    org={r.org}
                    title={d.title}
                    subtitle={d.subtitle}
                    onPress={() => router.push(d.href)}
                    right={<ChevronRightIcon width={18} height={18} color={colors.inkSecondary} />}
                  />
                );
              }),
            ]}
          </Group>
        )}
      </View>

      {data.recent_updates.length > 0 ? (
        <View className="gap-[12px]">
          <Head title="Recent updates" />
          <Group>
            {data.recent_updates.slice(0, 5).map((update, i) => {
              const d = describeUpdate(update);
              return (
                <GroupRow
                  key={`${update.kind}-${update.at}-${i}`}
                  org={update.org}
                  title={d.title}
                  subtitle={d.subtitle}
                  onPress={
                    update.kind === 'join'
                      ? () => router.push(`/org/${update.org.id}?tab=people&segment=members`)
                      : () => router.push(`/event/${update.event.id}`)
                  }
                  right={
                    <Text className="font-roboto text-[13px] leading-[16px] text-lhlSecondaryTextGrey">
                      {shortAgo(update.at, now)}
                    </Text>
                  }
                />
              );
            })}
          </Group>
        </View>
      ) : null}

      <View className="gap-[12px]">
        <Head
          title="Your organizations"
          right={
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Register a new organization"
              hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
              onPress={() => router.push('/org/register')}
              // Compact pill (36 + slop to 44, app/lib/sizing.ts); was 22pt with a
              // 12px label that read as a caption, not a button.
              className="min-h-control-sm justify-center rounded-full bg-lhlBrandTint px-[14px]"
            >
              <Text className="font-roboto text-control text-lhlAccent">+ Register new org</Text>
            </Pressable>
          }
        />
        {data.organizations.map((org) => (
          <View
            key={org.id}
            className="gap-[12px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface p-[16px]"
            style={elevation.card}
          >
            <View className="flex-row items-center gap-[12px]">
              <OrgLogo name={org.name} uri={org.profile_picture} size={44} radius={8} />
              <View className="flex-1 gap-[4px]">
                <View className="flex-row items-center gap-[8px]">
                  <Text
                    numberOfLines={1}
                    className="font-roboto-semibold shrink text-[16px] leading-[19px] text-lhlInk"
                  >
                    {org.name}
                  </Text>
                  <Pill
                    label={org.role === 'admin' ? 'Admin' : 'Editor'}
                    tone={org.role === 'admin' ? 'tint' : 'neutral'}
                  />
                </View>
                <Text
                  numberOfLines={1}
                  className="font-roboto text-[13px] leading-[16px] text-lhlSecondaryTextGrey"
                >
                  {nextEventLine(org.next_event, now)}
                </Text>
              </View>
            </View>
            <View className="flex-row gap-[12px]">
              <ConsoleButton
                label="Open console"
                variant="primary"
                onPress={() => router.push(`/org/${org.id}`)}
              />
              <ConsoleButton
                label="Post"
                grow={false}
                widthClass="w-[90px]"
                accessibilityLabel={`Post an update for ${org.name}`}
                onPress={() => router.push(`/org/${org.id}/post`)}
              />
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}
