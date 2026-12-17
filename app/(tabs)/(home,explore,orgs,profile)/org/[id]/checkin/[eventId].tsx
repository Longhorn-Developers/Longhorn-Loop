// Live Check-in for one event (LOOP-366; replaces the LOOP-361 placeholder).
//
// Figma: "Org Console · Live Check-in" 10463:41625, its QR overlay
// 10463:41788. Reached from the console Overview's next-event card and the
// Events tab's Upcoming card ("Open check-in"). Server: LOOP-363's
// attendance routes (server/src/routes/attendance.worker.ts), open to the
// whole officer team — editors run the door too.
//
// Top to bottom: back + "Check-in", the event, the attendance card (checked
// in of going, walk-ins, not yet, show-rate ring), + Add walk-in, the Self
// check-in QR row, roster search, All / Checked in / Not yet, the roster,
// then Pause / End & save attendance.
//
// Calls that are not obvious from the markup:
//
// 1. POLLING. The roster refetches every 10 s while this screen is FOCUSED
//    (useIsFocused), so members scanning the door show up without a pull, and
//    an officer who backs out or switches apps stops paying for it.
//    Officer actions invalidate the roster immediately rather than waiting.
//
// 2. SEARCH AND FILTER ARE LOCAL. The route takes ?q=, but filtering the one
//    polled roster on the client keeps a single 10 s query instead of one per
//    keystroke, and keeps the segment counts steady while typing. The roster
//    is capped at 1000 server-side, far past any student-org event.
//
// 3. THE NUMBERS. "27 of 34 going" is Going RSVPs who checked in, over Going
//    RSVPs — the same base the server's show_rate uses, so the big number and
//    the ring always agree. Walk-ins (no RSVP) are their own chip, and "not
//    yet" is Going RSVPs still to arrive.
//
// 4. "SCAN A MEMBER" is the frame's primary button: the officer scans the
//    member's personal pass (app/checkin/pass.tsx) in ScanMemberModal, and
//    the server checks them in through the same path as the roster's Check
//    in, so method and points match. "+ Add walk-in" -- search by name, the
//    manual fallback for a member without their phone -- sits beside it as
//    the outline button, matching the frame's two-button row.
//
// 5. PAUSE / END are the server's door controls (POST /events/:id/checkin/
//    pause | resume | end). Pause holds the door shut without touching the
//    window -- scans get 409 CHECKIN_PAUSED -- and Resume reopens it (never
//    past the window's close). End sets the close to now and leaves; it is
//    idempotent, so ending an already-closed door just leaves. This replaced
//    editing checkin_closes_at, which could not tell "paused" from "closed"
//    and made Resume reset a custom window. Attendance is saved as it
//    happens, so "save" is the reassurance, not a step. Officers can still check people in by hand after either —
//    the manual route has no window check, by design.
//
// 6. The roster row's frame subtitle leads with major and class year
//    ("Aerospace '29 · Member"): personLine (checkinTypes) from the first
//    major and users.year_classification, which the attendance route returns,
//    then how the person is here (RSVP'd / Maybe / Walk-in). Someone who
//    skipped both at onboarding shows just the second half. Avatars use the console's one initials disc (lhlBrandTint) rather than
//    the frame's per-person pastel, which has no token.

import type { ApiEvent } from '@/app/components/EventCard';
import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import {
  ConsoleButton,
  InitialsAvatar,
  Pill,
  SegmentedControl,
} from '@/app/components/org/console/ConsoleUi';
import { describeError } from '@/app/components/org/console/OrgOfficersSection';
import AddWalkInModal from '@/app/components/org/console/checkin/AddWalkInModal';
import CheckinQrOverlay from '@/app/components/org/console/checkin/CheckinQrOverlay';
import ScanMemberModal from '@/app/components/org/console/checkin/ScanMemberModal';
import ShowRateRing from '@/app/components/org/console/checkin/ShowRateRing';
import {
  type AttendanceResponse,
  personLine,
  type RosterRow,
  windowLine,
  windowState,
} from '@/app/components/org/console/checkin/checkinTypes';
import {
  formatClock,
  parseServerDate,
  relativePill,
} from '@/app/components/org/console/eventTiming';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { ApiError, api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import { events as eventKeys, org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import LhlSearchIcon from '@/assets/icons/LhlSearchIcon';
import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import CheckSmallIcon from '@/assets/images/check-small.svg';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useIsFocused, useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

/** Note 1. */
const ROSTER_POLL_MS = 10_000;

type RosterFilter = 'all' | 'in' | 'not_yet';

/** Note 6: how this person is here. */
function attendanceKind(row: RosterRow): string {
  if (row.method === 'walk_in') return 'Walk-in';
  if (row.rsvp_status === 'going') return 'RSVP’d';
  if (row.rsvp_status === 'maybe') return 'Maybe';
  return 'Checked in';
}

/** Note 6: "Computer Science · Senior · RSVP’d". */
function rosterSubtitle(row: RosterRow): string {
  return [personLine(row.user), attendanceKind(row)].filter(Boolean).join(' · ');
}

function RosterRowView({
  row,
  pending,
  onCheckIn,
  onUndo,
}: {
  row: RosterRow;
  pending: boolean;
  onCheckIn: () => void;
  onUndo: () => void;
}) {
  const colors = useThemeColors();
  const name = `${row.user.first_name} ${row.user.last_name}`.trim() || row.user.email;
  const at = parseServerDate(row.checked_in_at);
  return (
    <View className="flex-row items-center gap-[12px] px-[16px] py-[12px]">
      <InitialsAvatar first={row.user.first_name} last={row.user.last_name} size={36} />
      <View className="flex-1 gap-[2px]">
        <Text numberOfLines={1} className="font-roboto-semibold text-[16px] text-lhlInk">
          {name}
        </Text>
        <Text numberOfLines={1} className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
          {rosterSubtitle(row)}
        </Text>
      </View>
      {pending ? (
        <View className="w-[92px] items-center">
          <ActivityIndicator color={colors.brand} />
        </View>
      ) : row.checked_in ? (
        // Tapping the time is the undo — the frame has no separate control,
        // and a confirm guards it.
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${name} checked in${at ? ` at ${formatClock(at)}` : ''}. Undo`}
          hitSlop={8}
          onPress={onUndo}
          className="flex-row items-center gap-[4px] rounded-[4px] bg-lhlSageFill p-[4px]"
        >
          <CheckSmallIcon width={11} height={11} color={colors.sageText} />
          <Text className="font-roboto text-[14px] text-lhlSageText">
            {/* "6:04" — the frame drops AM/PM; an event's arrivals share it. */}
            {at ? formatClock(at).slice(0, -3) : 'In'}
          </Text>
        </Pressable>
      ) : (
        <ConsoleButton
          label="Check in"
          grow={false}
          widthClass="w-[92px]"
          accessibilityLabel={`Check in ${name}`}
          onPress={onCheckIn}
        />
      )}
    </View>
  );
}

export default function EventCheckinScreen() {
  const elevation = useElevation();
  const colors = useThemeColors();
  const tabBarOverlap = useTabBarOverlap();
  const router = useRouter();
  const queryClient = useQueryClient();
  const focused = useIsFocused();
  const params = useLocalSearchParams<{ id: string; eventId: string }>();
  const orgId = Number(params.id);
  const eventId = Number(params.eventId);
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;
  const enabled = !!token && Number.isFinite(eventId);

  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<RosterFilter>('all');
  const [qrOpen, setQrOpen] = useState(false);
  const [walkInOpen, setWalkInOpen] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [walkInError, setWalkInError] = useState<string | null>(null);
  const [undoRow, setUndoRow] = useState<RosterRow | null>(null);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingUserId, setPendingUserId] = useState<number | null>(null);

  const roster = useQuery({
    queryKey: eventKeys.attendance(eventId),
    queryFn: () => api.get<AttendanceResponse>(`/events/${eventId}/attendance`, { token }),
    enabled,
    refetchInterval: focused ? ROSTER_POLL_MS : false,
    refetchIntervalInBackground: false,
  });
  // For the location line only; the same cache entry the event page reads.
  const detail = useQuery({
    queryKey: eventKeys.detail(eventId),
    queryFn: () => api.get<ApiEvent>(`/events/${eventId}`, { token }),
    enabled,
  });

  const refreshRoster = () => {
    queryClient.invalidateQueries({ queryKey: eventKeys.attendance(eventId) });
    // The Events tab's Past card reads checkin_count off the org's list.
    if (Number.isFinite(orgId)) {
      queryClient.invalidateQueries({ queryKey: orgKeys.eventsAll(orgId) });
    }
  };

  const checkIn = useMutation({
    mutationFn: (userId: number) => api.post(`/events/${eventId}/attendance/${userId}`, { token }),
    onMutate: (userId) => {
      setActionError(null);
      setWalkInError(null);
      setPendingUserId(userId);
    },
    onSuccess: () => refreshRoster(),
    onError: (err) => {
      const message = describeError(err, 'Could not check them in. Try again.');
      if (walkInOpen) setWalkInError(message);
      else setActionError(message);
    },
    onSettled: () => setPendingUserId(null),
  });

  const undo = useMutation({
    mutationFn: (userId: number) =>
      api.delete(`/events/${eventId}/attendance/${userId}`, { token }),
    onMutate: (userId) => {
      setActionError(null);
      setPendingUserId(userId);
    },
    onSuccess: () => refreshRoster(),
    onError: (err) => setActionError(describeError(err, 'Could not undo that check-in.')),
    onSettled: () => setPendingUserId(null),
  });

  // Note 5.
  const setClose = useMutation({
    mutationFn: (action: 'pause' | 'resume' | 'end') =>
      api.post(`/events/${eventId}/checkin/${action}`, { token }),
    onSuccess: () => {
      refreshRoster();
      queryClient.invalidateQueries({ queryKey: eventKeys.checkinQr(eventId) });
    },
    onError: (err) => setActionError(describeError(err, 'Could not change the check-in window.')),
  });

  const data = roster.data;
  const attendees = data?.attendees ?? [];
  const now = new Date();

  // Note 3.
  const goingIn = attendees.filter((a) => a.rsvp_status === 'going' && a.checked_in).length;
  const going = data?.counts.going ?? 0;
  const notYet = Math.max(going - goingIn, 0);
  const checkedIn = attendees.filter((a) => a.checked_in).length;

  // Note 2.
  const needle = search.trim().toLowerCase();
  const matching = needle
    ? attendees.filter(
        (a) =>
          `${a.user.first_name} ${a.user.last_name}`.toLowerCase().includes(needle) ||
          a.user.email.toLowerCase().includes(needle),
      )
    : attendees;
  const shown = matching.filter((a) =>
    filter === 'all' ? true : filter === 'in' ? a.checked_in : !a.checked_in,
  );

  const start = parseServerDate(data?.event.start_datetime ?? null);
  const location = detail.data?.location_short?.trim() || null;
  const eventLine = [start ? relativePill(start, now) : null, location].filter(Boolean).join(' · ');
  const isOpen = data?.window.is_open ?? false;
  // Note 5.
  const paused = !!data?.window.paused;

  if (!token) {
    return (
      <SafeAreaView className="flex-1 items-center justify-center bg-lhlBackgroundColor">
        <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
          Sign in to run check-in.
        </Text>
      </SafeAreaView>
    );
  }

  const forbidden =
    roster.error instanceof ApiError &&
    (roster.error.status === 403 || roster.error.status === 404);

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
      <ScrollView
        className="flex-1"
        // Content 10463:41626: 20 side padding, 24 between sections.
        contentContainerStyle={{
          gap: 24,
          paddingHorizontal: 20,
          paddingTop: 16,
          // Clear of the floating tab bar: this screen is pushed inside a tab now.
          paddingBottom: 40 + tabBarOverlap,
        }}
        keyboardShouldPersistTaps="handled"
      >
        {/* --- Top bar (10463:41627) --- */}
        <View className="gap-[12px]">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back"
            hitSlop={12}
            onPress={() => router.back()}
            className="flex-row items-center gap-[14px] self-start"
          >
            <ArrowLeftIcon width={15} height={15} color={colors.ink} />
            <Text
              accessibilityRole="header"
              className="font-roboto-semibold text-[19px] leading-[28.5px] text-lhlInk"
            >
              Check-in
            </Text>
          </Pressable>
          {data ? (
            <View className="gap-[4px]">
              <Text
                accessibilityRole="header"
                className="font-roboto-semibold text-[20px] text-lhlInk"
              >
                {data.event.title}
              </Text>
              {eventLine ? (
                <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
                  {eventLine}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>

        {roster.isLoading ? (
          <ActivityIndicator color={colors.brand} />
        ) : roster.isError ? (
          <View className="items-center gap-[4px] py-[24px]">
            <Text className="font-roboto-semibold text-center text-[16px] text-lhlInk">
              {forbidden ? 'Check-in isn’t available' : 'Couldn’t load check-in'}
            </Text>
            <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
              {forbidden
                ? 'Only this organization’s officers can run check-in for a published event.'
                : 'Check your connection and try again.'}
            </Text>
          </View>
        ) : data ? (
          <>
            {/* --- Summary (10463:41636) --- */}
            <View className="gap-[12px]">
              <View
                className="flex-row items-center gap-[16px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface p-[16px]"
                style={elevation.card}
              >
                <View className="flex-1 gap-[8px]">
                  <Text className="font-roboto-semibold text-[12px] text-lhlAccent">
                    {windowState(data.window, now)}
                  </Text>
                  <View className="flex-row items-end gap-[4px]">
                    <Text className="font-roboto-semibold text-[32px] leading-[33px] text-lhlInk">
                      {goingIn}
                    </Text>
                    <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
                      of {going} going
                    </Text>
                  </View>
                  <View className="flex-row flex-wrap gap-[8px]">
                    <Pill
                      label={`+${data.counts.walk_ins} walk-in${data.counts.walk_ins === 1 ? '' : 's'}`}
                      tone="warm"
                      semibold
                    />
                    <Pill label={`${notYet} not yet`} tone="tint" semibold />
                  </View>
                </View>
                <ShowRateRing rate={data.counts.show_rate} />
              </View>

              {/* Note 4. */}
              <View className="flex-row gap-[12px]">
                <ConsoleButton
                  label="Scan a member"
                  variant="primary"
                  size="large"
                  onPress={() => {
                    setActionError(null);
                    setScanOpen(true);
                  }}
                />
                <ConsoleButton
                  label="+ Add walk-in"
                  size="large"
                  onPress={() => {
                    setWalkInError(null);
                    setWalkInOpen(true);
                  }}
                />
              </View>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Open the self check-in QR code"
                onPress={() => setQrOpen(true)}
                className="flex-row items-center gap-[12px] rounded-[8px] border border-lhlBorderSoft bg-lhlSurface px-[16px] py-[12px]"
                style={elevation.card}
              >
                <View className="flex-1 gap-[2px]">
                  <Text className="font-roboto-semibold text-[16px] text-lhlInk">
                    Self check-in QR
                  </Text>
                  <Text
                    numberOfLines={1}
                    className="font-roboto text-[14px] text-lhlSecondaryTextGrey"
                  >
                    {windowLine(data.window)}
                  </Text>
                </View>
                <Pill label="Open QR Code" tone="tint" semibold />
              </Pressable>
            </View>

            {actionError ? (
              <Text className="font-roboto -my-[12px] text-center text-[12px] text-lhlDestructiveRed">
                {actionError}
              </Text>
            ) : null}

            {/* --- Roster (10463:41663) --- */}
            <View className="gap-[12px]">
              <View className="flex-row items-center gap-[8px] rounded-[8px] border border-lhlBorderSoft bg-lhlSurface px-[16px] py-[12px]">
                <LhlSearchIcon size={15} color={colors.ink} />
                <TextInput
                  value={search}
                  onChangeText={setSearch}
                  placeholder="Search roster..."
                  placeholderTextColor={colors.inkSecondary}
                  autoCapitalize="none"
                  autoCorrect={false}
                  accessibilityLabel="Search roster"
                  className="font-roboto flex-1 p-0 text-[16px] text-lhlInk"
                />
              </View>

              <SegmentedControl<RosterFilter>
                value={filter}
                onChange={setFilter}
                segments={[
                  { key: 'all', label: `All · ${matching.length}` },
                  {
                    key: 'in',
                    label: `Checked in · ${matching.filter((a) => a.checked_in).length}`,
                  },
                  {
                    key: 'not_yet',
                    label: `Not yet · ${matching.filter((a) => !a.checked_in).length}`,
                  },
                ]}
              />

              {shown.length === 0 ? (
                <View
                  className="items-center rounded-[16px] border border-lhlBorderSoft bg-lhlSurface px-[16px] py-[24px]"
                  style={elevation.card}
                >
                  <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
                    {attendees.length === 0
                      ? 'No RSVPs yet. Walk-ins you add will show here.'
                      : needle
                        ? `No one on the roster matches “${search.trim()}”.`
                        : filter === 'in'
                          ? 'No one has checked in yet.'
                          : 'Everyone’s checked in.'}
                  </Text>
                </View>
              ) : (
                <View
                  className="overflow-hidden rounded-[16px] border border-lhlBorderSoft bg-lhlSurface"
                  style={elevation.card}
                >
                  {shown.map((row, index) => (
                    <View key={row.user.id}>
                      {index > 0 ? <View className="h-px bg-lhlBorderSoft" /> : null}
                      <RosterRowView
                        row={row}
                        pending={pendingUserId === row.user.id}
                        onCheckIn={() => checkIn.mutate(row.user.id)}
                        onUndo={() => setUndoRow(row)}
                      />
                    </View>
                  ))}
                </View>
              )}
            </View>

            {/* --- Footer (10463:41723), note 5 --- */}
            <View className="gap-[8px]">
              <View className="flex-row gap-[12px]">
                <ConsoleButton
                  label={setClose.isPending ? 'Saving…' : paused ? 'Resume' : 'Pause'}
                  size="large"
                  disabled={setClose.isPending || (!isOpen && !paused)}
                  onPress={() => setClose.mutate(paused ? 'resume' : 'pause')}
                />
                <ConsoleButton
                  label="End & save attendance"
                  variant="primary"
                  size="large"
                  disabled={setClose.isPending}
                  onPress={() => setConfirmEnd(true)}
                />
              </View>
              <Text className="font-roboto text-center text-[12px] text-lhlSecondaryTextGrey">
                {checkedIn} checked in so far · saved as they arrive
              </Text>
            </View>
          </>
        ) : null}
      </ScrollView>

      <CheckinQrOverlay
        visible={qrOpen}
        eventId={eventId}
        title={[data?.event.title, location].filter(Boolean).join(' · ')}
        token={token}
        onClose={() => setQrOpen(false)}
      />

      <ScanMemberModal
        visible={scanOpen}
        eventId={eventId}
        token={token}
        onCheckedIn={refreshRoster}
        onClose={() => setScanOpen(false)}
      />

      <AddWalkInModal
        visible={walkInOpen}
        eventId={eventId}
        token={token}
        pendingUserId={pendingUserId}
        error={walkInError}
        onPick={(userId) =>
          checkIn.mutate(userId, {
            onSuccess: () => {
              setWalkInOpen(false);
              // The picker's "Checked in" labels are stale now.
              queryClient.removeQueries({
                queryKey: [...eventKeys.detail(eventId), 'attendance-search'],
              });
            },
          })
        }
        onClose={() => setWalkInOpen(false)}
      />

      <ProfileModal
        visible={undoRow !== null}
        onDismiss={() => setUndoRow(null)}
        title="Undo check-in?"
        body={
          undoRow
            ? `${undoRow.user.first_name || 'They'} will show as not checked in, and any points from this check-in are taken back.`
            : ''
        }
        actions={
          <>
            <ModalAction label="Cancel" variant="outline" onPress={() => setUndoRow(null)} />
            <ModalAction
              label="Undo"
              variant="ink"
              onPress={() => {
                if (undoRow) undo.mutate(undoRow.user.id);
                setUndoRow(null);
              }}
            />
          </>
        }
      />

      <ProfileModal
        visible={confirmEnd}
        onDismiss={() => setConfirmEnd(false)}
        title="End check-in?"
        body="The door QR stops working now. Everyone checked in is already saved, and you can still check people in by hand."
        actions={
          <>
            <ModalAction label="Cancel" variant="outline" onPress={() => setConfirmEnd(false)} />
            <ModalAction
              label="End"
              variant="brand"
              onPress={() => {
                setConfirmEnd(false);
                setClose.mutate('end', { onSuccess: () => router.back() });
              }}
            />
          </>
        }
      />
    </SafeAreaView>
  );
}
