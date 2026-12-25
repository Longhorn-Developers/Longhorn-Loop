import BellIcon from '@/assets/images/bell.svg';
import Spinner from '@/app/components/Spinner';
import { ArrowLeft } from 'phosphor-react-native';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Dimensions,
  Image,
  Pressable,
  SectionList,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { useThemeColors } from '@/app/lib/themeColors';
import { useElevation } from '@/app/lib/elevation';
import { API_BASE_URL } from '@/app/config/api';
import { api } from '@/app/lib/api';
import { useOpenInTabs } from '@/app/lib/openInTabs';
import { notifications as notificationKeys, org as orgKeys } from '@/app/lib/queryKeys';
import { useQueryClient } from '@tanstack/react-query';
import { hitSlopFor } from '@/app/lib/tapTarget';
import FadeInOnOpen from '@/app/components/FadeInOnOpen';

// ---------- Types ----------

interface Notification {
  id: number;
  type: string;
  title: string;
  subtitle: string | null;
  avatar_url: string | null;
  thumbnail_url: string | null;
  event_id: number | null;
  /** The org a row is about (migration 0038); null on old rows and event-only types. */
  org_id?: number | null;
  read_at: string | null;
  created_at: string;
}

interface Section {
  title: string;
  data: Notification[];
}

// ---------- Helpers ----------

function groupByDate(items: Notification[]): Section[] {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterdayStart = new Date(todayStart);
  yesterdayStart.setDate(yesterdayStart.getDate() - 1);
  const weekStart = new Date(todayStart);
  weekStart.setDate(weekStart.getDate() - 7);

  const today: Notification[] = [];
  const yesterday: Notification[] = [];
  const lastWeek: Notification[] = [];

  for (const n of items) {
    const d = new Date(n.created_at);
    if (d >= todayStart) today.push(n);
    else if (d >= yesterdayStart) yesterday.push(n);
    else if (d >= weekStart) lastWeek.push(n);
  }

  const sections: Section[] = [];
  if (today.length) sections.push({ title: 'Today', data: today });
  if (yesterday.length) sections.push({ title: 'Yesterday', data: yesterday });
  if (lastWeek.length) sections.push({ title: 'Last 7 Days', data: lastWeek });
  return sections;
}

// ---------- Org notification targets (LOOP-367) ----------

/**
 * Where an org membership notification goes when tapped.
 *
 *   org_join_request   (to an admin)        People > Requests in the console
 *   org_role_change    (you're now admin)   the console
 *   org_join_approved  (to the requester)   the org page, now as a member
 *   org_point_request  (to the team)         Point Requests review (LOOP-379)
 *   org_point_request_decided (to the member) Your points (LOOP-380)
 *   org_points_awarded (to the member)  Your points: an officer's manual
 *                                        award / deduction (LOOP-383)
 *
 * Rows carry `org_id` since migration 0038, which is what is opened. Rows the
 * backfill could not match keep org_id null and fall back to resolving the
 * org by NAME: these types are written with the org's name as their title,
 * matched against the caller's own orgs — /orgs/mine for the officer-side
 * types, /orgs/joined for the member-side ones. Two orgs sharing a name in
 * one person's list is the only miss there, and it lands on the first.
 */
const ORG_NOTIFICATION_TYPES = new Set([
  'org_join_request',
  'org_role_change',
  'org_join_approved',
  'org_point_request',
  'org_point_request_decided',
  'org_points_awarded',
]);

/** Officer-side types: the fallback looks the org up in /orgs/mine. */
const OFFICER_SIDE_TYPES = new Set(['org_join_request', 'org_role_change', 'org_point_request']);

function orgNotificationPath(type: string, orgId: number): string {
  switch (type) {
    case 'org_join_request':
      return `/org/${orgId}?tab=people&segment=requests`;
    case 'org_role_change':
      return `/org/${orgId}`;
    case 'org_point_request':
      return `/org/${orgId}/point-requests`;
    case 'org_point_request_decided':
    case 'org_points_awarded':
      return `/org/${orgId}/points`;
    default:
      return `/org/${orgId}/profile`;
  }
}

interface OrgListRow {
  id: number;
  name: string;
}

// ---------- NotificationRow ----------

const { width: SCREEN_WIDTH } = Dimensions.get('window');
const SNAP_THRESHOLD = 90; // px to reveal delete button
const DELETE_THRESHOLD = SCREEN_WIDTH * 0.35; // full-swipe delete

function NotificationRow({
  item,
  onDelete,
  onPress,
}: {
  item: Notification;
  onDelete: (id: number) => void;
  /** Set for notifications that lead somewhere (LOOP-367's org types). */
  onPress?: () => void;
}) {
  const colors = useThemeColors();
  const isUnread = !item.read_at;
  const translateX = useSharedValue(0);
  const rowHeight = useSharedValue(72);
  const rowOpacity = useSharedValue(1);
  const isSnapped = useSharedValue(false); // locked at delete-button position
  const startX = useSharedValue(0);
  const isDeletingRef = useRef(false);

  const triggerDelete = useCallback(() => {
    if (isDeletingRef.current) return;
    isDeletingRef.current = true;
    onDelete(item.id);
  }, [item.id, onDelete]);

  const collapseAndDelete = useCallback(() => {
    'worklet';
    translateX.value = withTiming(-SCREEN_WIDTH, { duration: 200 }, () => {
      rowHeight.value = withTiming(0, { duration: 200 });
      rowOpacity.value = withTiming(0, { duration: 200 }, () => {
        runOnJS(triggerDelete)();
      });
    });
  }, [translateX, rowHeight, rowOpacity, triggerDelete]);

  const panGesture = Gesture.Pan()
    .activeOffsetX([-15, 15]) // must move 15px horizontally before activating (fixes scroll conflict)
    .failOffsetY([-10, 10]) // cancel if vertical movement > 10px (lets scroll take over)
    .onStart(() => {
      startX.value = translateX.value;
    })
    .onUpdate((e) => {
      const newX = startX.value + e.translationX;
      // Allow left swipe only, clamp at 0
      translateX.value = Math.min(0, newX);
    })
    .onEnd((e) => {
      const currentX = translateX.value;
      const velocity = e.velocityX;

      // Full swipe delete — past threshold or fast flick
      if (currentX < -DELETE_THRESHOLD || velocity < -800) {
        collapseAndDelete();
        return;
      }

      // Snap to show delete button — between half-snap and threshold
      if (currentX < -(SNAP_THRESHOLD * 0.5)) {
        isSnapped.value = true;
        translateX.value = withSpring(-SNAP_THRESHOLD, {
          damping: 20,
          stiffness: 200,
        });
        return;
      }

      // Snap back to closed
      isSnapped.value = false;
      translateX.value = withSpring(0, {
        damping: 20,
        stiffness: 200,
      });
    });

  const handleDeleteTap = useCallback(() => {
    // Animate off-screen then collapse
    translateX.value = withTiming(-SCREEN_WIDTH, { duration: 200 }, () => {
      rowHeight.value = withTiming(0, { duration: 200 });
      rowOpacity.value = withTiming(0, { duration: 200 }, () => {
        runOnJS(triggerDelete)();
      });
    });
  }, [translateX, rowHeight, rowOpacity, triggerDelete]);

  // Animated styles
  const rowAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }],
  }));

  const containerAnimatedStyle = useAnimatedStyle(() => ({
    height: rowHeight.value,
    opacity: rowOpacity.value,
    overflow: 'hidden' as const,
  }));

  const deleteBackgroundStyle = useAnimatedStyle(() => {
    const progress = Math.min(Math.abs(translateX.value) / DELETE_THRESHOLD, 1);
    return {
      opacity: 0.3 + progress * 0.7,
    };
  });

  return (
    <Animated.View style={containerAnimatedStyle}>
      <View style={{ position: 'relative', flex: 1 }}>
        {/* Red delete background — sits behind the row */}
        <Animated.View
          style={[
            {
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: 0,
              right: 0,
              backgroundColor: colors.destructive,
              justifyContent: 'center',
              alignItems: 'flex-end',
            },
            deleteBackgroundStyle,
          ]}
        >
          {/* Tappable delete button area */}
          <TouchableOpacity
            accessibilityRole="button"
            onPress={handleDeleteTap}
            activeOpacity={0.7}
            style={{
              width: SNAP_THRESHOLD,
              height: '100%',
              justifyContent: 'center',
              alignItems: 'center',
            }}
          >
            <Text
              style={{
                color: '#fff', // theme-exempt: label on the filled destructive swipe background, white in both themes
                fontWeight: '700',
                fontSize: 16,
              }}
            >
              Delete
            </Text>
          </TouchableOpacity>
        </Animated.View>

        {/* Foreground row that slides */}
        <GestureDetector gesture={panGesture}>
          <Animated.View style={rowAnimatedStyle}>
            {/* The pan only activates past 15px sideways, so a tap reaches
                this Pressable. */}
            <Pressable
              disabled={!onPress}
              onPress={onPress}
              accessibilityRole={onPress ? 'button' : undefined}
              className="flex-row items-center px-5 py-3 bg-lhlBackgroundColor gap-3"
            >
              {/* Unread dot */}
              {isUnread && (
                <View
                  style={{
                    position: 'absolute',
                    left: 8,
                    width: 6,
                    height: 6,
                    borderRadius: 3,
                    backgroundColor: colors.brand,
                  }}
                />
              )}

              {/* Avatar */}
              {item.avatar_url ? (
                <Image
                  accessible={false}
                  importantForAccessibility="no"
                  source={{ uri: item.avatar_url }}
                  className="w-10 h-10 rounded-full shrink-0"
                />
              ) : (
                <View
                  className="w-10 h-10 rounded-full shrink-0 items-center justify-center"
                  style={{ backgroundColor: colors.brand }}
                >
                  <Text
                    style={{
                      color: '#fff', // theme-exempt: initial sits on the filled brand avatar, white in both themes
                      fontWeight: '700',
                      fontSize: 16,
                    }}
                  >
                    {item.title.charAt(0).toUpperCase()}
                  </Text>
                </View>
              )}

              {/* Text content */}
              <View className="flex-1 gap-0.5">
                <Text
                  className="text-sm leading-5"
                  style={{
                    fontWeight: isUnread ? '700' : '400',
                    color: isUnread ? colors.ink : colors.inkSecondary,
                  }}
                  numberOfLines={2}
                >
                  {item.title}
                </Text>
                {item.subtitle ? (
                  <Text
                    className="text-[13px] leading-[18px]"
                    style={{ color: isUnread ? colors.inkSecondary : colors.inkMuted }}
                    numberOfLines={1}
                  >
                    {item.subtitle}
                  </Text>
                ) : null}
              </View>

              {/* Event thumbnail */}
              {item.thumbnail_url ? (
                <Image
                  accessible={false}
                  importantForAccessibility="no"
                  source={{ uri: item.thumbnail_url }}
                  className="w-14 h-14 rounded-lg shrink-0"
                />
              ) : (
                <View className="w-14 h-14 rounded-lg shrink-0 bg-lhlPlaceholderGrey" />
              )}
            </Pressable>
          </Animated.View>
        </GestureDetector>
      </View>
    </Animated.View>
  );
}

// ---------- Main Screen ----------

export default function NotificationsScreen() {
  const elevation = useElevation();
  const colors = useThemeColors();
  const router = useRouter();
  // Root-stack screen: tab routes open via useOpenInTabs, not router.push.
  // See app/lib/openInTabs.ts for why a push would duplicate the tabs.
  const openInTabs = useOpenInTabs();
  const { data } = useOnboarding();
  const token = data.token || null;
  // This screen owns its list in local state rather than through react-query,
  // but the home bell badge reads the same endpoint through the cache. Deleting
  // here has to poke that cache or the badge keeps counting rows that are gone.
  const queryClient = useQueryClient();

  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [toastVisible, setToastVisible] = useState(false);

  const pendingDeleteRef = useRef<{ id: number; item: Notification; index: number } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastOpacityVal = useSharedValue(0);

  // Fetch notifications from backend.
  useEffect(() => {
    if (!token) {
      setIsLoading(false);
      return;
    }

    const fetchNotifications = async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/notifications`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const result = await res.json();
          const rows: Notification[] = result.notifications ?? [];
          setNotifications(rows);
          // LOOP-306: opening the screen is what marks them read. Local state is
          // left alone on purpose, so the dots still show what was new on this
          // visit; the bell reads the query cache, so that is what gets refreshed.
          // Not awaited: the list should not wait on it, and a failure only
          // means they are still unread next time.
          if (rows.some((n) => !n.read_at)) {
            fetch(`${API_BASE_URL}/notifications/read`, {
              method: 'PATCH',
              headers: { Authorization: `Bearer ${token}` },
            })
              .then(() => queryClient.invalidateQueries({ queryKey: notificationKeys.list() }))
              .catch(() => {});
          }
        }
      } catch {
        // Silently fail — show empty state
      } finally {
        setIsLoading(false);
      }
    };

    fetchNotifications();
  }, [token, queryClient]);

  // LOOP-367: see ORG_NOTIFICATION_TYPES.
  const openOrgNotification = async (item: Notification) => {
    if (!token) return;
    if (item.org_id) {
      openInTabs(orgNotificationPath(item.type, item.org_id));
      return;
    }
    const officerSide = OFFICER_SIDE_TYPES.has(item.type);
    try {
      const list = officerSide
        ? await queryClient.fetchQuery({
            queryKey: orgKeys.mine(),
            queryFn: () => api.get<{ organizations: OrgListRow[] }>('/orgs/mine', { token }),
          })
        : await queryClient.fetchQuery({
            queryKey: orgKeys.joined(),
            queryFn: () => api.get<{ organizations: OrgListRow[] }>('/orgs/joined', { token }),
          });
      const match = list.organizations.find((o) => o.name === item.title);
      if (!match) return;
      openInTabs(orgNotificationPath(item.type, match.id));
    } catch {
      // Offline or the list failed: the tap just doesn't navigate.
    }
  };

  const sections = groupByDate(notifications);
  const isEmpty = notifications.length === 0;

  const toastAnimatedStyle = useAnimatedStyle(() => ({
    opacity: toastOpacityVal.value,
  }));

  const showToast = () => {
    setToastVisible(true);
    toastOpacityVal.value = withTiming(1, { duration: 200 });
  };

  const hideToast = (callback?: () => void) => {
    toastOpacityVal.value = withTiming(0, { duration: 200 });
    setTimeout(() => {
      setToastVisible(false);
      callback?.();
    }, 220);
  };

  const handleDelete = (id: number) => {
    const index = notifications.findIndex((n) => n.id === id);
    if (index === -1) return;
    const item = notifications[index];

    // Commit any already-pending delete
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    setNotifications((prev) => prev.filter((n) => n.id !== id));
    pendingDeleteRef.current = { id, item, index };
    showToast();

    timerRef.current = setTimeout(() => {
      const deletedId = pendingDeleteRef.current?.id;
      pendingDeleteRef.current = null;
      timerRef.current = null;
      hideToast();

      // Fire-and-forget delete to backend.
      if (deletedId && token) {
        fetch(`${API_BASE_URL}/notifications/${deletedId}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        })
          .then(() => queryClient.invalidateQueries({ queryKey: notificationKeys.list() }))
          .catch(() => {});
      }
    }, 4000);
  };

  const handleUndo = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    const pending = pendingDeleteRef.current;
    pendingDeleteRef.current = null;

    if (pending) {
      setNotifications((prev) => {
        const newList = [...prev];
        newList.splice(pending.index, 0, pending.item);
        return newList;
      });
    }

    hideToast();
  };

  const handleClearAll = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pendingDeleteRef.current = null;
    hideToast();
    setNotifications([]);

    // Fire-and-forget clear all to backend.
    if (token) {
      fetch(`${API_BASE_URL}/notifications`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      })
        .then(() => queryClient.invalidateQueries({ queryKey: notificationKeys.list() }))
        .catch(() => {});
    }
  };

  return (
    <GestureHandlerRootView className="flex-1">
      <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top', 'left', 'right']}>
        {/* Header */}
        <View className="flex-row items-center justify-between px-5 py-4">
          <TouchableOpacity
            hitSlop={hitSlopFor(40, 40)}
            accessibilityRole="button"
            accessibilityLabel="Go back"
            onPress={() => router.back()}
            className="w-10 h-10 justify-center"
          >
            <ArrowLeft size={24} color={colors.ink} />
          </TouchableOpacity>

          <Text className="text-lg font-bold text-lhlInk">Notifications</Text>

          {notifications.length > 0 ? (
            // min-h-tap: drawn at the 44pt floor (app/lib/sizing.ts); it was
            // only as tall as its 14pt label.
            <TouchableOpacity
              accessibilityRole="button"
              onPress={handleClearAll}
              className="min-h-tap w-[60px] items-end justify-center"
            >
              <Text className="text-sm text-lhlAccent font-semibold">Clear all</Text>
            </TouchableOpacity>
          ) : (
            <View className="w-[60px]" />
          )}
        </View>

        <View className="h-px bg-lhlDivider mx-5" />

        {/* Content */}
        {isLoading ? (
          <View className="flex-1 items-center justify-center">
            <Spinner />
          </View>
        ) : isEmpty ? (
          <View className="flex-1 items-center justify-center px-10">
            {/* The app's own bell, not the system emoji — which renders as a
                different glyph on every platform and cannot take the theme. */}
            <BellIcon
              width={44}
              height={50}
              color={colors.placeholder}
              style={{ marginBottom: 16 }}
            />
            <Text className="text-base text-lhlSecondaryTextGrey font-semibold mb-2 text-center">
              No new notifications
            </Text>
            <Text className="text-sm text-lhlMutedText text-center">
              When you have upcoming events or activity, they&apos;ll show up here.
            </Text>
          </View>
        ) : (
          <FadeInOnOpen style={{ flex: 1 }}>
            <SectionList
              sections={sections}
              keyExtractor={(item) => item.id.toString()}
              renderItem={({ item }) => (
                <NotificationRow
                  item={item}
                  onDelete={handleDelete}
                  onPress={
                    ORG_NOTIFICATION_TYPES.has(item.type)
                      ? () => void openOrgNotification(item)
                      : item.type === 'event_feedback_request' && item.event_id
                        ? // LOOP-375: the invitation to answer the event's form.
                          () => openInTabs(`/event/${item.event_id}/feedback`)
                        : undefined
                  }
                />
              )}
              renderSectionHeader={({ section: { title } }) => (
                <Text className="text-[13px] font-semibold text-lhlAccent px-5 pt-4 pb-2 bg-lhlBackgroundColor">
                  {title}
                </Text>
              )}
              contentContainerStyle={{ paddingBottom: 120 }}
              showsVerticalScrollIndicator={false}
              stickySectionHeadersEnabled={false}
            />
          </FadeInOnOpen>
        )}

        {/* Undo Toast */}
        {toastVisible && (
          <Animated.View
            className="absolute bottom-[100px] left-5 right-5 bg-lhlInk rounded-xl px-4 py-[14px] flex-row items-center justify-between"
            style={[toastAnimatedStyle, elevation.floating]}
          >
            {/* surface, not white: the panel is bg-lhlInk, which is near-white in
                dark mode — a fixed white label would vanish. surface inverts with it. */}
            <Text className="text-lhlSurface text-sm flex-1">Notification deleted</Text>
            {/* A 44pt band (app/lib/sizing.ts) pulled back by -my-[12px], so the
                toast keeps its height and the band sits in its py-[14px]. */}
            <TouchableOpacity
              accessibilityRole="button"
              onPress={handleUndo}
              className="-my-[12px] min-h-tap justify-center"
            >
              {/* Not accent: this panel is bg-lhlInk in BOTH themes, so an
                  orange label sits at ~2.4:1 on it either way. On an inverted
                  surface the action reads by weight, not by hue. */}
              <Text className="ml-4 text-sm font-bold underline text-lhlSurface">Undo</Text>
            </TouchableOpacity>
          </Animated.View>
        )}
      </SafeAreaView>
    </GestureHandlerRootView>
  );
}
