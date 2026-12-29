// Orgs tab → My Orgs (LOOP-331).
//
// Figma: "Orgs - My Orgs Toggle" (10087:45065). Top to bottom:
//
//   0. Member / Manage · N switch (LOOP-381, 10463:38904 / 10463:39093) --
//      only for someone on at least one org's officer team. Manage mode is
//      ManageOrgsPanel; N is the number of to-do rows across their teams.
//   1. Up next  -- the soonest upcoming event across the user's orgs.
//   2. NEEDS YOU (10463:39415): the caller's unpaid dues (GET /orgs/mine/dues,
//      LOOP-340: "AIAA dues – $20 · Due Fri – covers Fall semester · Pay"),
//      for everyone; then, for officers, up to two people-waiting rows from
//      GET /orgs/mine/attention ("3 join requests · AIAA - you're an admin" +
//      Review), the nudge that sends them to Manage. Dues are TRACKING only:
//      Pay opens the org's own link through the external-link warning
//      (useOpenLinkGuard), and the row goes away when an officer marks the
//      member paid in the console. Loop never takes a payment.
//   3. YOUR ORGS -- All / Joined / Following.
//   4. UPCOMING -- events from those orgs.
//
// WHERE THE DATA COMES FROM
//   Joined    GET /orgs/mine       the management team (admin | editor), plus
//             GET /orgs/joined     regular memberships (LOOP-336), badged
//                                  MEMBER. A member who does not follow the
//                                  org appears from /joined alone (LOOP-380).
//   Following GET /orgs/following  new with this ticket. Until the Worker is
//                                  redeployed the deployed API 404s it, so an
//                                  error reads as "follows nothing" rather than
//                                  blanking the whole tab.
//   Upcoming  GET /orgs/:id/profile/events?tab=upcoming, one per org, capped
//             at UPCOMING_ORG_CAP. There is no cross-org events endpoint, and
//             the per-org one is what the org page already reads, so the two
//             screens share cache entries (org.publicEvents). The cap keeps a
//             user who follows forty orgs from firing forty requests; members'
//             orgs are taken first because they are the ones you show up to.
//
// THE UP NEXT CARD (LOOP-340). Buttons are "View event" and "Directions",
// except while the event's door is open: then the first becomes "Check in"
// (to the same door-QR scanner as the org page's Check in action, LOOP-366)
// until the caller is checked in, when it reads "Checked in". The window and
// the caller's attendance ride on the per-org events rows (checkin,
// viewer_checked_in); see GET /orgs/:orgId/profile/events. Checking in
// invalidates org.all (app/checkin/[eventId].tsx), which refetches them.
// Beside "Check in" sits "My pass" (app/checkin/pass.tsx): when the officer
// would rather scan the member, or the member's camera won't read the door
// code, their own pass is one tap from the card they're already looking at.
//
// "ROOM CHANGED" (LOOP-340) shows when a published event moved within 48h of
// its start, or during it (shared/eventLocationChange.ts has the rule and the
// why); the old room is drawn struck through before the new one. PATCH
// /events/:id records the move (events.previous_location, migration 0043).
//
// "12 MIN WALK FROM GDC" (LOOP-340) needs both ends: the user's home building
// (users.home_building, set on Edit Profile; GET /users/me resolves it to a
// position) and the venue (the event's own pin, else the venue_building the
// org events route resolves from the location text). Either one missing --
// no home building, an online event, a room the building list can't place --
// and the line is simply not drawn. Same building at both ends draws nothing
// too: "1 min walk from GDC" to a room in GDC is noise. The minutes are the
// event page's estimate (walkMinutesFor, straight line at walking pace).

import * as haptics from '@/app/lib/haptics';
import type { ApiEvent } from '@/app/components/EventCard';
import { checkinOpenNow, type MemberCheckinWindow, useTickingNow } from '@/app/lib/checkinOpen';
import { SegmentedControl } from '@/app/components/org/console/ConsoleUi';
import ManageOrgsPanel, {
  describeAttention,
  useMineAttention,
} from '@/app/components/orgs/ManageOrgsPanel';
import PeopleIcon from '@/assets/images/people.svg';
import { Chip, OrgLogo, RowCard, UpcomingEventRow } from '@/app/components/orgs/OrgsUi';
import SectionHeader from '@/app/components/SectionHeader';
import { api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { org as orgKeys, user as userKeys } from '@/app/lib/queryKeys';
import { useOpenRegisterOrg, useRunsNoOrg } from '@/app/lib/registerOrg';
import { distanceMeters, walkMinutesFor } from '@/app/lib/useEventLocation';
import { useGoingEventIds } from '@/app/lib/useGoingEventIds';
import OpenLinkModal, { useOpenLinkGuard } from '@/app/components/modals/OpenLinkModal';
import { describeDueDate, formatDuesAmount } from '@/shared/orgDues';
import { isRecentRoomChange } from '@/shared/eventLocationChange';
import { useThemeColors } from '@/app/lib/themeColors';
import { TYPE } from '@/app/lib/typography';
import { ChevronRightIcon } from '@/assets/icons/LhlOrgsIcons';
import CheckmarkIcon from '@/assets/images/checkmark.svg';
import LocationIcon from '@/assets/images/location.svg';
import VerifiedIcon from '@/assets/images/verified.svg';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import React, { useMemo, useState } from 'react';
import { ActivityIndicator, Linking, Platform, Pressable, Text, View } from 'react-native';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';

/** Most orgs whose upcoming events are fetched for the Upcoming list. */
const UPCOMING_ORG_CAP = 8;
/** Rows shown under UPCOMING before "See all". */
const UPCOMING_PREVIEW = 3;

interface MineOrg {
  id: number;
  name: string;
  profile_picture: string | null;
  verified: boolean;
  role: 'admin' | 'editor';
  event_count: number;
  /** All-time points and tier name (LOOP-369); null while the program is off. */
  points?: number | null;
  tier?: string | null;
}

/** A row of GET /orgs/joined (LOOP-336; is_following .. event_count LOOP-380). */
interface JoinedOrg {
  id: number;
  name: string;
  profile_picture: string | null;
  verified?: boolean;
  /** Officer role when they are also on the team, else null. */
  role?: 'admin' | 'editor' | null;
  is_following?: boolean;
  follower_count?: number;
  event_count?: number;
  points?: number | null;
  tier?: string | null;
}

/**
 * "Silver · 185 pts" (My Orgs member mode, 10463:38904), or null when the
 * org runs no points program -- the row then keeps its usual subtitle.
 */
function pointsLine(o: { points?: number | null; tier?: string | null }): string | null {
  if (o.points === null || o.points === undefined) return null;
  const pts = `${o.points.toLocaleString()} pt${o.points === 1 ? '' : 's'}`;
  return o.tier ? `${o.tier} · ${pts}` : pts;
}

interface FollowedOrg {
  id: number;
  name: string;
  profile_picture: string | null;
  verified: boolean;
  category: string | null;
  follower_count: number;
}

/** One row of Your Orgs, after merging the two sources. */
export interface MyOrgRow {
  id: number;
  name: string;
  profile_picture: string | null;
  verified: boolean;
  relation: 'admin' | 'editor' | 'member' | 'following';
  subtitle: string;
}

/** "1 event", "12 events". */
function plural(n: number, noun: string): string {
  return `${n.toLocaleString()} ${noun}${n === 1 ? '' : 's'}`;
}

type OrgFilter = 'all' | 'joined' | 'following';

/** An org events row, with the fields only My Orgs reads (LOOP-340). */
export type OrgUpcomingEvent = ApiEvent & {
  checkin?: MemberCheckinWindow | null;
  viewer_checked_in?: boolean;
  /** Room before the latest move of a published event (migration 0043). */
  previous_location?: string | null;
  location_changed_at?: string | null;
  /** The UT building the location text names, when it names one. */
  venue_building?: PlacedBuilding | null;
};

/** A UT building with its position, as the server resolves it. */
interface PlacedBuilding {
  code: string;
  name: string;
  latitude: number;
  longitude: number;
}

/** The slice of GET /users/me this panel reads (the Profile tab's cache entry). */
interface MeHomeBuilding {
  user: { home_building_detail?: PlacedBuilding | null };
}

/** "12 min walk from GDC", or null when either end is unknown (file header). */
function walkLine(event: OrgUpcomingEvent, home: PlacedBuilding | null | undefined) {
  if (!home) return null;
  const venue =
    event.latitude != null && event.longitude != null
      ? { latitude: event.latitude, longitude: event.longitude }
      : event.venue_building;
  if (!venue) return null;
  if (event.venue_building?.code === home.code) return null;
  return `${walkMinutesFor(distanceMeters(home, venue))} min walk from ${home.code}`;
}

/** A row of GET /orgs/mine/dues (LOOP-340). */
interface MineDue {
  id: number;
  amount_cents: number;
  label: string | null;
  due_date: string | null;
  payment_url: string | null;
  org: { id: number; name: string; profile_picture: string | null };
}

interface MineDuesResponse {
  dues: MineDue[];
}

/** The viewer's local calendar date, YYYY-MM-DD, for describeDueDate. */
function localToday(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

interface OrgEventsResponse {
  events: OrgUpcomingEvent[];
}

/**
 * Joined + Following as one list. Membership wins: an admin who also follows
 * their own org sees it once, badged ADMIN, not twice.
 */
export function useMyOrgs(token: string | null) {
  const mine = useQuery({
    queryKey: orgKeys.mine(),
    queryFn: () => api.get<{ organizations: MineOrg[] }>('/orgs/mine', { token }),
    enabled: !!token,
  });
  const following = useQuery({
    queryKey: orgKeys.following(),
    queryFn: () => api.get<{ organizations: FollowedOrg[] }>('/orgs/following', { token }),
    enabled: !!token,
    // See the file header: a 404 here is an un-deployed Worker, not a fault
    // worth retrying.
    retry: false,
  });

  // Regular memberships (LOOP-336) carry the member's points too (LOOP-380):
  // a followed org the caller is also a member of shows tier · points.
  const joinedOrgs = useQuery({
    queryKey: orgKeys.joined(),
    queryFn: () => api.get<{ organizations: JoinedOrg[] }>('/orgs/joined', { token }),
    enabled: !!token,
    retry: false,
  });

  const rows = useMemo<MyOrgRow[]>(() => {
    const joined = (mine.data?.organizations ?? []).map<MyOrgRow>((o) => ({
      id: o.id,
      name: o.name,
      profile_picture: o.profile_picture,
      verified: o.verified,
      relation: o.role,
      subtitle: pointsLine(o) ?? `You’re an ${o.role} · ${plural(o.event_count, 'event')}`,
    }));
    const teamIds = new Set(joined.map((o) => o.id));
    // Regular members (officers already came from /mine and win, as before).
    const members = (joinedOrgs.data?.organizations ?? [])
      .filter((o) => !teamIds.has(o.id))
      .map<MyOrgRow>((o) => ({
        id: o.id,
        name: o.name,
        profile_picture: o.profile_picture,
        verified: !!o.verified,
        relation: 'member',
        subtitle:
          pointsLine(o) ??
          (o.event_count !== undefined ? `Member · ${plural(o.event_count, 'event')}` : 'Member'),
      }));
    const joinedIds = new Set([...teamIds, ...members.map((o) => o.id)]);
    const followed = (following.data?.organizations ?? [])
      .filter((o) => !joinedIds.has(o.id))
      .map<MyOrgRow>((o) => ({
        id: o.id,
        name: o.name,
        profile_picture: o.profile_picture,
        verified: o.verified,
        relation: 'following',
        subtitle: [o.category, plural(o.follower_count, 'follower')].filter(Boolean).join(' · '),
      }));
    return [...joined, ...members, ...followed];
  }, [mine.data, following.data, joinedOrgs.data]);

  return { rows, isLoading: mine.isLoading || joinedOrgs.isLoading };
}

export function RelationBadge({ relation }: { relation: MyOrgRow['relation'] }) {
  if (relation === 'admin' || relation === 'editor') {
    return (
      <View className="rounded-full border-[0.5px] border-lhlBurntOrange bg-lhlBrandTint px-[5px] py-[2px]">
        {/* Badge text, not a TYPE role: Medium at 11 (Home's smallest step) so it
            stays a tag beside a 16pt name. Accent because it sits on the tint. */}
        <Text className="font-roboto-medium text-[11px] text-lhlAccent">
          {relation === 'admin' ? 'ADMIN' : 'EDITOR'}
        </Text>
      </View>
    );
  }
  if (relation === 'member') {
    return (
      <View className="rounded-full bg-lhlFillWarm px-[5px] py-[2px]">
        <Text className="font-roboto-medium text-[11px] text-lhlSecondaryTextGrey">MEMBER</Text>
      </View>
    );
  }
  return (
    <View className="rounded-full bg-lhlSegmentTrack px-[5px] py-[2px]">
      <Text className="font-roboto-medium text-[11px] text-lhlSecondaryTextGrey">FOLLOWING</Text>
    </View>
  );
}

/** "TONIGHT · 6:00 PM", "TOMORROW · 6:00 PM", "THU 11/26 · 6:00 PM". */
function upNextEyebrow(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const dayDiff = Math.round(
    (new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() -
      new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) /
      86_400_000,
  );
  let when: string;
  if (dayDiff <= 0) when = d.getHours() >= 17 ? 'TONIGHT' : 'TODAY';
  else if (dayDiff === 1) when = 'TOMORROW';
  else
    when = `${d.toLocaleDateString([], { weekday: 'short' }).toUpperCase()} ${
      d.getMonth() + 1
    }/${d.getDate()}`;
  return `${when} · ${time}`;
}

/**
 * Walking directions to an event. Same URL shapes as useEventLocation's
 * openInMaps, built inline because that hook geocodes and asks for the
 * viewer's location on mount, which a list card has no business doing.
 */
function openDirections(event: ApiEvent) {
  const target =
    event.latitude != null && event.longitude != null
      ? `${event.latitude},${event.longitude}`
      : event.location_full || event.location_short
        ? encodeURIComponent(`${event.location_full || event.location_short}, Austin, TX`)
        : null;
  if (!target) return;
  const url =
    Platform.OS === 'ios'
      ? `http://maps.apple.com/?daddr=${target}&dirflg=w`
      : `https://www.google.com/maps/dir/?api=1&destination=${target}&travelmode=walking`;
  Linking.openURL(url).catch(() => {});
}

function UpNextCard({
  event,
  home,
}: {
  event: OrgUpcomingEvent;
  home: PlacedBuilding | null | undefined;
}) {
  const elevation = useElevation();
  const router = useRouter();
  const colors = useThemeColors();
  const where = event.location_short || event.location_full;
  const canDirect = (event.latitude != null && event.longitude != null) || !!where;
  // Checked in wins over the window: an officer's manual check-in can land
  // before the door opens, and after it closes "Checked in" is still true.
  const checkedIn = !!event.viewer_checked_in;
  const nowMs = useTickingNow();
  const canCheckIn = !checkedIn && checkinOpenNow(event.checkin, nowMs);
  // "Room changed" (LOOP-340): the 48h rule lives in shared/ so the server
  // tests pin the same thing this reads.
  const roomChanged = !!where && isRecentRoomChange(event, nowMs);
  const walk = walkLine(event, home);
  return (
    // The screen's one featured card: it leads the tab, so it alone sits higher.
    <View
      className="mx-[20px] gap-[10px] rounded-[10px] border border-lhlBrandTint bg-lhlSurfaceRaised px-[12px] py-[14px]"
      style={elevation.featured}
    >
      {/* The card's own small-caps eyebrow reads as Home's page eyebrow, brand
          on the white surface (accent is kept for text on the tint fill). */}
      <Text style={TYPE.pageEyebrow} className="text-lhlAccent">
        {upNextEyebrow(event.start_datetime)}
      </Text>
      <View className="gap-[4px]">
        <View className="flex-row items-center gap-[6px]">
          <Text numberOfLines={1} style={TYPE.cardTitle} className="shrink text-lhlInk">
            {event.title}
          </Text>
          {event.org_verified ? (
            <VerifiedIcon width={14} height={14} accessibilityLabel="Verified organization" />
          ) : null}
        </View>
        {roomChanged ? (
          // The chip names what happened; the struck-through room is what the
          // reader may still have in their head, so it sits right before the
          // new one rather than being dropped.
          <View className="flex-row items-center gap-[6px] self-start rounded-full bg-lhlDestructiveSoft px-[8px] py-[2px]">
            <Text className="font-roboto-medium text-[11px] text-lhlDestructiveRed">
              ROOM CHANGED
            </Text>
          </View>
        ) : null}
        {where ? (
          <View
            className="flex-row items-center gap-[4px]"
            accessibilityLabel={
              roomChanged ? `Moved from ${event.previous_location} to ${where}` : undefined
            }
          >
            <LocationIcon width={13} height={13} color={colors.ink} />
            {roomChanged ? (
              <Text
                numberOfLines={1}
                style={[TYPE.body, { textDecorationLine: 'line-through' }]}
                className="max-w-[45%] shrink text-lhlSecondaryTextGrey"
              >
                {event.previous_location}
              </Text>
            ) : null}
            <Text
              numberOfLines={1}
              style={TYPE.body}
              className={`shrink ${roomChanged ? 'text-lhlInk' : 'text-lhlSecondaryTextGrey'}`}
            >
              {where}
            </Text>
          </View>
        ) : null}
        {walk ? (
          <Text numberOfLines={1} style={TYPE.body} className="text-lhlSecondaryTextGrey">
            {walk}
          </Text>
        ) : null}
        <Text style={TYPE.body} className="text-lhlSecondaryTextGrey">
          {[event.host_organization_name, `${(event.rsvp_count ?? 0).toLocaleString()} going`]
            .filter(Boolean)
            .join(' · ')}
        </Text>
      </View>
      {/* Was a 30pt row from the Figma; the buttons are compact (36) with slop
          to 44 now, like every in-card button (app/lib/sizing.ts). */}
      <View className="flex-row gap-[7px]">
        {checkedIn ? (
          // A state, not a button: tapping it would only re-open the scanner
          // to be told "already checked in". The event is still a tap away.
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Checked in to ${event.title}. View event`}
            onPress={() => {
              haptics.tap();
              router.push(`/event/${event.id}`);
            }}
            hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
            className="min-h-control-sm flex-1 flex-row items-center justify-center gap-[6px] rounded-[8px] bg-lhlSageFill"
          >
            <CheckmarkIcon width={12} height={12} color={colors.sageText} />
            <Text style={TYPE.button} className="text-lhlSageText">
              Checked in
            </Text>
          </Pressable>
        ) : canCheckIn ? (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Check in to ${event.title}`}
              onPress={() => router.push('/checkin/scan')}
              hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
              className="min-h-control-sm flex-1 items-center justify-center rounded-[8px] bg-lhlBurntOrange"
            >
              <Text style={TYPE.button} className="text-white">
                Check in
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Show my check-in pass for an officer to scan"
              onPress={() => router.push('/checkin/pass')}
              hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
              className="min-h-control-sm flex-1 items-center justify-center rounded-[8px] bg-lhlBrandTint"
            >
              <Text style={TYPE.button} className="text-lhlAccent">
                My pass
              </Text>
            </Pressable>
          </>
        ) : (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              haptics.tap();
              router.push(`/event/${event.id}`);
            }}
            hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
            className="min-h-control-sm flex-1 items-center justify-center rounded-[8px] bg-lhlBurntOrange"
          >
            <Text style={TYPE.button} className="text-white">
              View event
            </Text>
          </Pressable>
        )}
        {canDirect ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Directions to ${where ?? event.title}`}
            onPress={() => openDirections(event)}
            hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
            className="min-h-control-sm flex-1 items-center justify-center rounded-[8px] bg-lhlBrandTint"
          >
            <Text style={TYPE.button} className="text-lhlAccent">
              Directions
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export default function MyOrgsPanel({
  token,
  onDiscover,
}: {
  token: string | null;
  /** Switches the screen to Discover -- the empty state's way out. */
  onDiscover: () => void;
}) {
  const elevation = useElevation();
  const runsNoOrg = useRunsNoOrg(token);
  const openRegister = useOpenRegisterOrg();
  const router = useRouter();
  const colors = useThemeColors();
  const [filter, setFilter] = useState<OrgFilter>('all');
  const [mode, setMode] = useState<'member' | 'manage'>('member');
  const [now] = useState(() => new Date());
  const attention = useMineAttention(token);
  // The switch exists only for officers: Manage mode is about their teams.
  const isOfficer = (attention.data?.organizations.length ?? 0) > 0;
  const [showAllUpcoming, setShowAllUpcoming] = useState(false);
  const { rows, isLoading } = useMyOrgs(token);
  const going = useGoingEventIds(token);
  // The home building for the Up next walk line. Same key as the Profile tab
  // and Edit Profile, so saving a building there refreshes this.
  const me = useQuery({
    queryKey: userKeys.me(),
    queryFn: () => api.get<MeHomeBuilding>('/users/me', { token }),
    enabled: !!token,
  });
  const home = me.data?.user.home_building_detail ?? null;
  const duesQuery = useQuery({
    queryKey: orgKeys.mineDues(),
    queryFn: () => api.get<MineDuesResponse>('/orgs/mine/dues', { token }),
    enabled: !!token,
    // An older deployed Worker 404s this route; the rows then just don't show.
    retry: false,
  });
  const openLink = useOpenLinkGuard();

  const joinedCount = rows.filter((r) => r.relation !== 'following').length;
  const followingCount = rows.length - joinedCount;
  const visibleRows = rows.filter((r) =>
    filter === 'all'
      ? true
      : filter === 'joined'
        ? r.relation !== 'following'
        : r.relation === 'following',
  );

  // Joined orgs come first in `rows`, so slicing takes them before follows.
  const eventOrgIds = rows.slice(0, UPCOMING_ORG_CAP).map((r) => r.id);
  const eventQueries = useQueries({
    queries: eventOrgIds.map((id) => ({
      queryKey: orgKeys.publicEvents(id, 'upcoming'),
      queryFn: () =>
        api.get<OrgEventsResponse>(`/orgs/${id}/profile/events?tab=upcoming`, { token }),
      enabled: !!token,
    })),
  });
  // Merged and sorted on every render: at most UPCOMING_ORG_CAP x 100 rows,
  // and useQueries hands back a fresh array each render anyway, so a memo
  // keyed on it would never hit.
  const upcoming: OrgUpcomingEvent[] = [];
  const seen = new Set<number>();
  for (const q of eventQueries) {
    for (const e of q.data?.events ?? []) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      upcoming.push(e);
    }
  }
  upcoming.sort(
    (a, b) => new Date(a.start_datetime).getTime() - new Date(b.start_datetime).getTime(),
  );

  if (isLoading) {
    return <ActivityIndicator className="mt-[40px]" color={colors.brand} />;
  }

  if (rows.length === 0) {
    return (
      <View
        className="mx-[20px] mt-[32px] items-center rounded-[16px] border border-lhlBorderSoft bg-lhlSurface px-[20px] py-[28px]"
        style={elevation.card}
      >
        <Text style={TYPE.cardTitle} className="text-center text-lhlInk">
          No orgs yet
        </Text>
        {/* lineHeight kept: a centred paragraph that wraps needs the air. */}
        <Text
          style={[TYPE.body, { lineHeight: 18 }]}
          className="mt-[6px] text-center text-lhlSecondaryTextGrey"
        >
          Follow organizations to see their events and meetings here.
        </Text>
        <Pressable
          hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
          accessibilityRole="button"
          onPress={onDiscover}
          className="mt-[14px] min-h-control-sm items-center justify-center rounded-[8px] bg-lhlBurntOrange px-[20px]"
        >
          <Text style={TYPE.button} className="text-white">
            Discover orgs
          </Text>
        </Pressable>
        {runsNoOrg ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Run an org? Register it"
            onPress={() => openRegister()}
            className="mt-[4px] min-h-tap items-center justify-center"
          >
            <Text className="font-roboto text-center text-control text-lhlSecondaryTextGrey">
              Run an org? <Text className="font-roboto-semibold text-lhlAccent">Register it</Text>
            </Text>
          </Pressable>
        ) : null}
      </View>
    );
  }

  const nextUp = upcoming[0];
  const listed = showAllUpcoming ? upcoming : upcoming.slice(0, UPCOMING_PREVIEW);

  // Member / Manage · N (10463:39103): the console's segmented control, 20 in.
  const modeSwitch = isOfficer ? (
    <View className="px-[20px]">
      <SegmentedControl<'member' | 'manage'>
        segments={[
          { key: 'member', label: 'Member' },
          {
            key: 'manage',
            label: attention.data?.counts.total
              ? `Manage · ${attention.data.counts.total}`
              : 'Manage',
          },
        ]}
        value={mode}
        onChange={setMode}
      />
    </View>
  ) : null;

  if (isOfficer && mode === 'manage') {
    return (
      <View className="gap-[24px] pt-[24px]">
        {modeSwitch}
        <ManageOrgsPanel token={token} />
      </View>
    );
  }

  // NEEDS YOU (10463:39415): people waiting on this officer, at most two.
  const roles = new Map((attention.data?.organizations ?? []).map((o) => [o.id, o.role]));
  const nudges = (attention.data?.attention ?? [])
    .filter((row) => row.kind === 'join_requests' || row.kind === 'point_requests')
    .slice(0, 2);
  const duesRows = duesQuery.data?.dues ?? [];
  const needsCount = duesRows.length + nudges.length;

  return (
    <View className="gap-[24px] pt-[24px]">
      {modeSwitch}
      {nextUp ? <UpNextCard event={nextUp} home={home} /> : null}

      {needsCount > 0 ? (
        <View className="gap-[12px] px-[20px]">
          <SectionHeader title="Needs You" count={needsCount} />
          {duesRows.map((due) => {
            const when = describeDueDate(due.due_date, localToday(now));
            const subtitle =
              [when, due.label ? `covers ${due.label}` : null].filter(Boolean).join(' – ') ||
              (due.payment_url ? 'Pay through the org’s link' : 'Pay an officer');
            const title = `${due.org.name} dues – ${formatDuesAmount(due.amount_cents)}`;
            const payUrl = due.payment_url;
            return (
              <RowCard
                key={`dues-${due.id}`}
                accessibilityLabel={`${title}. ${subtitle}${payUrl ? '. Pay' : ''}`}
                onPress={() =>
                  payUrl ? openLink.request(payUrl) : router.push(`/org/${due.org.id}/profile`)
                }
              >
                <OrgLogo name={due.org.name} uri={due.org.profile_picture} size={40} />
                <View className="flex-1 gap-[2px]">
                  <Text numberOfLines={1} style={TYPE.cardTitle} className="text-lhlInk">
                    {title}
                  </Text>
                  <Text numberOfLines={1} style={TYPE.body} className="text-lhlSecondaryTextGrey">
                    {subtitle}
                  </Text>
                </View>
                {payUrl ? (
                  <View className="h-[30px] items-center justify-center rounded-[8px] bg-lhlBurntOrange px-[14px]">
                    <Text style={TYPE.button} className="text-white">
                      Pay
                    </Text>
                  </View>
                ) : null}
              </RowCard>
            );
          })}
          {nudges.map((row) => {
            const d = describeAttention(row, now);
            const role = roles.get(row.org.id);
            return (
              <RowCard
                key={`${row.kind}-${row.org.id}`}
                accessibilityLabel={`${d.title}, ${row.org.name}. Review`}
                onPress={() => router.push(d.href)}
              >
                <View className="h-[42px] w-[40px] items-center justify-center rounded-[8px] border border-lhlBurntOrange bg-lhlBrandTint">
                  <PeopleIcon width={20} height={20} color={colors.accent} />
                </View>
                <View className="flex-1 gap-[2px]">
                  <Text numberOfLines={1} style={TYPE.cardTitle} className="text-lhlInk">
                    {d.title}
                  </Text>
                  <Text numberOfLines={1} style={TYPE.body} className="text-lhlSecondaryTextGrey">
                    {row.org.name}
                    {role ? ` - you’re an ${role}` : ''}
                  </Text>
                </View>
                <View className="h-[30px] items-center justify-center rounded-[8px] border border-lhlDivider bg-lhlSurfaceGrey px-[10px]">
                  <Text style={TYPE.button} className="text-lhlSecondaryTextGrey">
                    Review
                  </Text>
                </View>
              </RowCard>
            );
          })}
        </View>
      ) : null}

      <View className="gap-[12px] px-[20px]">
        <SectionHeader title="Your Orgs" />
        {/* Their own row, not beside the title: next to it they only fit the
            widest phones, so the layout changed with the device and the counts. */}
        <View className="flex-row flex-wrap gap-[6px]">
          <Chip
            label={`All ${rows.length}`}
            selected={filter === 'all'}
            onPress={() => setFilter('all')}
          />
          <Chip
            label={`Joined ${joinedCount}`}
            selected={filter === 'joined'}
            onPress={() => setFilter('joined')}
          />
          <Chip
            label={`Following ${followingCount}`}
            selected={filter === 'following'}
            onPress={() => setFilter('following')}
          />
        </View>
        {visibleRows.length === 0 ? (
          <Text style={TYPE.body} className="text-lhlSecondaryTextGrey">
            {filter === 'joined'
              ? 'You haven’t joined any orgs yet.'
              : 'You’re not following any orgs yet.'}
          </Text>
        ) : (
          visibleRows.map((row) => (
            <RowCard
              key={row.id}
              accessibilityLabel={row.name}
              onPress={() => router.push(`/org/${row.id}/profile`)}
            >
              <OrgLogo name={row.name} uri={row.profile_picture} size={44} />
              <View className="flex-1 gap-[2px]">
                <View className="flex-row items-center gap-[8px]">
                  <Text numberOfLines={1} style={TYPE.cardTitle} className="shrink text-lhlInk">
                    {row.name}
                  </Text>
                  <RelationBadge relation={row.relation} />
                </View>
                {row.subtitle ? (
                  <Text numberOfLines={1} style={TYPE.body} className="text-lhlSecondaryTextGrey">
                    {row.subtitle}
                  </Text>
                ) : null}
              </View>
              <ChevronRightIcon size={18} color={colors.ink} />
            </RowCard>
          ))
        )}
      </View>

      <View className="gap-[12px] px-[20px]">
        <SectionHeader
          title="Upcoming"
          onViewAll={
            upcoming.length > UPCOMING_PREVIEW && !showAllUpcoming
              ? () => setShowAllUpcoming(true)
              : undefined
          }
        />
        {upcoming.length === 0 ? (
          <Text style={TYPE.body} className="text-lhlSecondaryTextGrey">
            No upcoming events from your orgs.
          </Text>
        ) : (
          <View className="gap-[12px]">
            {listed.map((e) => (
              <UpcomingEventRow key={e.id} event={e} going={going.has(e.id)} />
            ))}
          </View>
        )}
      </View>
      <OpenLinkModal {...openLink.modalProps} />
    </View>
  );
}
