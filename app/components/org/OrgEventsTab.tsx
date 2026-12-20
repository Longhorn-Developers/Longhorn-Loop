// Events tab of the Org Management console (LOOP-136 design, LOOP-240 build,
// redesigned for the six-tab console in LOOP-365).
//
// Figma: "Org Console · Events" — Upcoming 10463:41185, Drafts 10463:41337,
// Past 10463:41473. A 45pt "+ Create event" button, a three-way segmented
// control "Upcoming · N / Drafts · N / Past · N", then one card per event:
// a 52x56 date tile, a status pill, title, a meta line, a stat line and a row
// of 36pt buttons. Measurements are the frames' own (see ConsoleUi).
//
// ---------------------------------------------------------------------------
// Calls that are not obvious from the markup:
//
// 1. THE SEGMENTS ARE SERVER TABS. GET /orgs/:orgId/events?tab=upcoming|
//    drafts|past (LOOP-360) does the split and the ordering (upcoming start
//    ASC, drafts last-edited first, past most recent first) and returns all
//    three counts on every response, so the labels are right whichever
//    segment loaded first. The Upcoming entry is the same cache entry the
//    Overview's next-event card reads. This replaced LOOP-240's client-side
//    Upcoming / Past sections, and with it the search / chip / sort row the
//    old frame drew — the redesign has none of them.
//
// 2. DELETE EXISTS NOW. LOOP-240 shipped without one because nothing in the
//    API removed an event; DELETE /events/:id (LOOP-277) has since landed. It
//    CANCELS rather than deleting the row (attendees are told it was
//    cancelled, RSVP history survives), so the frame's Delete is on Drafts —
//    where nobody has RSVP'd and "delete" is what it means — behind a confirm.
//    A cancelled row is still returned by the console route, so the list
//    filters it (withoutCancelled).
//
// 3. THE BUTTONS FOLLOW THE EVENT, NOT A FIXED LAYOUT. The Upcoming frame
//    gives "Open check-in" only to the event happening tonight, "Message
//    going" to later events people have RSVP'd to, and "Share" to one nobody
//    has yet — so the card picks by the same rules rather than drawing every
//    button on every card.
//
// 4. PAST RATING AND SHOW RATE. The frame's "4.6 rating" pill is the row's
//    average_rating (the mean headline rating, the number the Feedback
//    results screen leads with, LOOP-375). Drawn only when at least one
//    response is rated -- an event with no feedback gets no pill rather than
//    an empty or "0.0" one. "41 attended · 79% show rate" is real: checkin_count comes
//    from event_attendance (LOOP-363) and the rate is that over Going. With
//    no check-ins the line says how many were going instead.
//
// The buttons are gated on can_manage from the server (admins AND editors —
// both manage events). PATCH / DELETE /events/:id re-check the caller's role
// on every request, so hiding a button is a courtesy, not the boundary.

import EditEventOverlay from '@/app/components/org/EditEventOverlay';
import {
  ConsoleButton,
  ConsoleEmptyState,
  DateTile,
  Pill,
  SegmentedControl,
} from '@/app/components/org/console/ConsoleUi';
import {
  withoutCancelled,
  type OrgEvent,
  type OrgEventTab,
  type OrgEventsResponse,
} from '@/app/components/org/console/consoleTypes';
import {
  dateTileTop,
  editedAgo,
  formatClock,
  isToday,
  monthDay,
  monthShort,
  parseServerDate,
  relativePill,
} from '@/app/components/org/console/eventTiming';
import { rsvpSummary } from '@/app/components/org/console/OrgOverviewTab';
import { useMessageGoing } from '@/app/components/org/console/useMessageGoing';
import ConfirmModal from '@/app/components/rsvp/ConfirmModal';
import { ApiError, api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { removeEventEverywhere } from '@/app/lib/invalidateEvent';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { shareEvent } from '@/app/lib/shareEvent';
import { useThemeColors } from '@/app/lib/themeColors';
import EditIcon from '@/assets/images/edit.svg';
import PeopleIcon from '@/assets/images/people.svg';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, Text, View } from 'react-native';

export type { OrgEvent } from '@/app/components/org/console/consoleTypes';

export interface OrgEventsTabProps {
  orgId: number;
  token: string | null;
  segment: OrgEventTab;
  onSegmentChange: (segment: OrgEventTab) => void;
  /** Past card's Insights button: open the Insights tab scoped to this event. */
  onOpenInsights: (eventId: number) => void;
}

/**
 * "Still needs a date and location" — what a draft is missing before it is
 * worth publishing. Only the date actually blocks publishing (the server's
 * rule); the rest are what makes the page worth opening, and are the fields
 * the frame names. The first item keeps its article and the rest drop it,
 * the way the frame reads: "a description and cover photo".
 */
export function draftHint(event: OrgEvent): string {
  const missing = [
    !event.start_datetime ? 'date' : null,
    !(event.location_short ?? event.location_full) ? 'location' : null,
    !event.description?.trim() ? 'description' : null,
    !event.image_url ? 'cover photo' : null,
  ].filter((item): item is string => item !== null);
  if (missing.length === 0) return 'Ready to publish';
  const [first, ...rest] = missing;
  const head = `a ${first}`;
  if (rest.length === 0) return `Still needs ${head}`;
  const last = rest.pop();
  return `Still needs ${[head, ...rest].join(', ')} and ${last}`;
}

export default function OrgEventsTab({
  orgId,
  token,
  segment,
  onSegmentChange,
  onOpenInsights,
}: OrgEventsTabProps) {
  const colors = useThemeColors();
  const router = useRouter();
  const queryClient = useQueryClient();
  const message = useMessageGoing(orgId);

  const [editing, setEditing] = useState<OrgEvent | null>(null);
  const [deleting, setDeleting] = useState<OrgEvent | null>(null);

  const events = useQuery({
    queryKey: orgKeys.events(orgId, { tab: segment }),
    queryFn: () => api.get<OrgEventsResponse>(`/orgs/${orgId}/events?tab=${segment}`, { token }),
    enabled: !!token && Number.isFinite(orgId),
  });

  // Counts ride on every tab's response; keep showing the last ones while a
  // newly picked segment loads, rather than flashing the labels count-less.
  const [counts, setCounts] = useState<OrgEventsResponse['counts'] | null>(null);
  const latestCounts = events.data?.counts ?? null;
  if (latestCounts && latestCounts !== counts) setCounts(latestCounts);

  const canManage = events.data?.can_manage ?? false;
  const rows = withoutCancelled(events.data?.events ?? []);
  const now = new Date();

  const remove = useMutation({
    mutationFn: (event: OrgEvent) => api.delete(`/events/${event.id}`, { token }),
    onSuccess: async (_data, event) => {
      setDeleting(null);
      // Out of this tab's lists, the org's public profile, Profile's My Events,
      // AND Home / Explore / View All -- the feeds were the part this used to
      // miss, so a cancelled event stayed one tap from a 404 for everyone who
      // had it cached. removeEventEverywhere covers eventsAll(orgId) and
      // myEventsAll() and drops the detail, so only what's console-specific is
      // left here.
      removeEventEverywhere(queryClient, event.id);
      await queryClient.invalidateQueries({ queryKey: orgKeys.analyticsAll(orgId) });
    },
    onError: (error) => {
      setDeleting(null);
      Alert.alert(
        'Could not delete event',
        error instanceof ApiError && error.status === 403
          ? 'You do not have permission to delete this event.'
          : 'Something went wrong. Please try again.',
      );
    },
  });

  const label = (name: string, key: OrgEventTab) => (counts ? `${name} · ${counts[key]}` : name);

  return (
    <View className="gap-[24px]">
      {canManage || !events.data ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push('/(tabs)/create')}
          className="min-h-[45px] items-center justify-center rounded-[8px] bg-lhlBurntOrange"
        >
          <Text className="font-roboto-semibold text-[16px] text-white">+ Create event</Text>
        </Pressable>
      ) : null}

      <SegmentedControl
        value={segment}
        onChange={onSegmentChange}
        segments={[
          { key: 'upcoming', label: label('Upcoming', 'upcoming') },
          { key: 'drafts', label: label('Drafts', 'drafts') },
          { key: 'past', label: label('Past', 'past') },
        ]}
      />

      {events.isLoading ? (
        <ActivityIndicator color={colors.brand} />
      ) : events.isError ? (
        <Text className="font-roboto text-center text-[12px] text-lhlDestructiveRed">
          Could not load this organization’s events.
        </Text>
      ) : rows.length === 0 ? (
        <ConsoleEmptyState
          title={
            segment === 'upcoming'
              ? 'No upcoming events'
              : segment === 'drafts'
                ? 'No drafts'
                : 'No past events yet'
          }
          body={
            segment === 'drafts'
              ? 'Save an event as a draft from Create to finish it later.'
              : segment === 'upcoming'
                ? 'Create an event and it will show up here.'
                : undefined
          }
        />
      ) : (
        <View className="gap-[12px]">
          {rows.map((event) =>
            segment === 'drafts' ? (
              <DraftCard
                key={event.id}
                event={event}
                now={now}
                canManage={canManage}
                onEdit={() => setEditing(event)}
                onDelete={() => setDeleting(event)}
              />
            ) : segment === 'past' ? (
              <PastCard
                key={event.id}
                event={event}
                onInsights={() => onOpenInsights(event.id)}
                onFeedback={() => router.push(`/org/${orgId}/feedback/${event.id}`)}
              />
            ) : (
              <UpcomingCard
                key={event.id}
                event={event}
                now={now}
                canManage={canManage}
                onCheckin={() => router.push(`/org/${orgId}/checkin/${event.id}`)}
                onMessage={() => message.open(event)}
                onShare={() => {
                  // Upcoming rows always have a start (the server tab requires
                  // one); the fallback only satisfies the nullable draft type.
                  void shareEvent({
                    ...event,
                    start_datetime: event.start_datetime ?? '',
                    event_url: null,
                  });
                }}
                onEdit={() => setEditing(event)}
              />
            ),
          )}
        </View>
      )}

      <EditEventOverlay
        visible={editing !== null}
        event={editing}
        orgId={orgId}
        token={token}
        onClose={() => setEditing(null)}
      />

      <ConfirmModal
        visible={deleting !== null}
        title={`Delete “${deleting?.title ?? ''}”?`}
        body={
          deleting?.is_draft
            ? 'This draft will be removed from your console. This can’t be undone.'
            : 'Anyone who saved or RSVP’d will no longer see it, and they will be notified. This can’t be undone.'
        }
        secondaryLabel="Keep"
        primaryLabel={remove.isPending ? 'Deleting…' : 'Delete'}
        primaryDestructive
        primaryDisabled={remove.isPending}
        onSecondary={() => setDeleting(null)}
        onPrimary={() => {
          if (deleting) remove.mutate(deleting);
        }}
      />
    </View>
  );
}

/** The white 16pt-radius card shell every event row shares (gap 12, p 16). */
function Card({ children }: { children: React.ReactNode }) {
  const elevation = useElevation();
  return (
    <View
      className="gap-[12px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface p-[16px]"
      style={elevation.card}
    >
      {children}
    </View>
  );
}

/** Tile + pill / title / meta — the "Top" row of every card. */
function CardTop({
  tile,
  pill,
  title,
  meta,
}: {
  tile: React.ReactNode;
  pill: React.ReactNode;
  title: string;
  meta: string;
}) {
  return (
    <View className="flex-row items-start gap-[12px]">
      {tile}
      <View className="flex-1 gap-[4px]">
        {pill}
        <Text numberOfLines={2} className="font-roboto-semibold text-[16px] text-lhlInk">
          {title}
        </Text>
        {meta ? (
          <Text numberOfLines={1} className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
            {meta}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function StatLine({ icon, text }: { icon: React.ReactNode; text: string }) {
  return (
    <View className="flex-row items-center gap-[8px]">
      {icon}
      <Text numberOfLines={1} className="font-roboto shrink text-[14px] text-lhlSecondaryTextGrey">
        {text}
      </Text>
    </View>
  );
}

function UpcomingCard({
  event,
  now,
  canManage,
  onCheckin,
  onMessage,
  onShare,
  onEdit,
}: {
  event: OrgEvent;
  now: Date;
  canManage: boolean;
  onCheckin: () => void;
  onMessage: () => void;
  onShare: () => void;
  onEdit: () => void;
}) {
  const colors = useThemeColors();
  const start = parseServerDate(event.start_datetime) ?? now;
  const today = isToday(start, now);
  const location = event.location_short ?? event.location_full;
  const { going, rest } = rsvpSummary(event);
  // Tonight's card already carries the time in its pill, so its meta line is
  // the room alone; later cards put the time first ("6:30 PM · ETC 2.136").
  const meta = today
    ? (location ?? '')
    : [formatClock(start), location].filter(Boolean).join(' · ');

  return (
    <Card>
      <CardTop
        tile={
          <DateTile
            top={dateTileTop(start, now)}
            bottom={String(start.getDate())}
            tone={today ? 'tint' : 'sage'}
          />
        }
        pill={<Pill label={relativePill(start, now)} tone={today ? 'brand' : 'sage'} semibold />}
        title={event.title}
        meta={meta}
      />
      <StatLine
        icon={<PeopleIcon width={18} height={18} color={colors.accent} />}
        text={[going, rest].filter(Boolean).join(' · ')}
      />
      {canManage ? (
        <View className="flex-row gap-[12px]">
          {today ? (
            <ConsoleButton label="Open check-in" variant="primary" onPress={onCheckin} />
          ) : event.rsvp_count > 0 ? (
            <ConsoleButton label="Message going" onPress={onMessage} />
          ) : (
            <ConsoleButton label="Share" onPress={onShare} />
          )}
          <ConsoleButton label="Edit" onPress={onEdit} accessibilityLabel={`Edit ${event.title}`} />
        </View>
      ) : null}
    </Card>
  );
}

function DraftCard({
  event,
  now,
  canManage,
  onEdit,
  onDelete,
}: {
  event: OrgEvent;
  now: Date;
  canManage: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const colors = useThemeColors();
  const start = parseServerDate(event.start_datetime);
  const edited = parseServerDate(event.updated_at);
  const meta = [
    start ? monthDay(start) : 'Not scheduled',
    edited ? `edited ${editedAgo(edited, now)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Card>
      <CardTop
        // The frame draws TBD / — on both drafts. A draft that HAS a date
        // shows it (grey, so it still reads as unpublished): "TBD" over an
        // event scheduled for Dec 12 would contradict its own meta line.
        tile={
          <DateTile
            top={start ? monthShort(start) : 'TBD'}
            bottom={start ? String(start.getDate()) : '—'}
            tone="muted"
          />
        }
        pill={<Pill label="Draft" tone="neutral" semibold />}
        title={event.title}
        meta={meta}
      />
      <StatLine
        icon={<EditIcon width={18} height={18} color={colors.accent} />}
        text={draftHint(event)}
      />
      {canManage ? (
        <View className="flex-row gap-[12px]">
          <ConsoleButton label="Continue editing" variant="primary" onPress={onEdit} />
          <ConsoleButton
            label="Delete"
            variant="destructive"
            grow={false}
            widthClass="w-[70px]"
            onPress={onDelete}
            accessibilityLabel={`Delete ${event.title}`}
          />
        </View>
      ) : null}
    </Card>
  );
}

function PastCard({
  event,
  onInsights,
  onFeedback,
}: {
  event: OrgEvent;
  onInsights: () => void;
  onFeedback: () => void;
}) {
  const colors = useThemeColors();
  const start = parseServerDate(event.start_datetime);
  const location = event.location_short ?? event.location_full;
  const meta = [start ? formatClock(start) : null, location].filter(Boolean).join(' · ');
  const attended = event.checkin_count ?? 0;
  const stat =
    attended > 0
      ? [
          `${attended} attended`,
          event.rsvp_count > 0
            ? `${Math.round((attended / event.rsvp_count) * 100)}% show rate`
            : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : `${event.rsvp_count} going`;

  return (
    <Card>
      <CardTop
        tile={
          <DateTile
            top={start ? monthShort(start) : '—'}
            bottom={start ? String(start.getDate()) : ''}
            tone="mutedInk"
          />
        }
        // Only once someone has rated it -- note 4 in the header.
        pill={
          event.average_rating != null && (event.rating_count ?? 0) > 0 ? (
            <Pill label={`${event.average_rating.toFixed(1)} rating`} tone="tint" />
          ) : null
        }
        title={event.title}
        meta={meta}
      />
      <StatLine icon={<PeopleIcon width={18} height={18} color={colors.accent} />} text={stat} />
      <View className="flex-row gap-[12px]">
        <ConsoleButton label="Insights" onPress={onInsights} />
        <ConsoleButton label="Feedback" onPress={onFeedback} />
      </View>
    </Card>
  );
}
