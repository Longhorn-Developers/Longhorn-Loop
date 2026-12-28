// Settings entry point (LOOP-184, build step 1 — Figma Frame 399).
//
// Also the org-management entry point: the Manage Organizations list is how a
// user reaches the console (LOOP-183) and the registration flow (LOOP-185).
//
// Deliberately two screens rather than one: this is the hub (a Settings row +
// the org list), while app/settings/preferences.tsx is the accordion shell.
// Collapsing them would put a search field over content that is mostly
// navigation.

import { useOnboarding } from '@/app/context/OnboardingContext';
import { api } from '@/app/lib/api';
import { useOpenInTabs } from '@/app/lib/openInTabs';
import { org as orgKeys, user as userKeys } from '@/app/lib/queryKeys';
import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import React from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useElevation } from '@/app/lib/elevation';
import { useThemeColors } from '@/app/lib/themeColors';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import { ConsoleButton } from '@/app/components/org/console/ConsoleUi';
import IconButton from '@/app/components/buttons/IconButton';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';

interface MyOrg {
  id: number;
  name: string;
  role: 'admin' | 'editor';
  verified: boolean;
  event_count: number;
}

interface MyOrgsResponse {
  organizations: MyOrg[];
}

export interface SettingsEntryScreenProps {
  /**
   * What the back control does. Defaults to router.back(), which is right for
   * the /settings route; the drawer in components/SettingsDrawer passes its
   * own close so the same component serves both without a second copy of the
   * org list.
   */
  onBack?: () => void;
}

/** The part of GET /users/me this screen reads (LOOP-402). */
type MeModeration = {
  user: {
    is_moderator?: boolean;
    suspension?: { text: string; review_requested: boolean } | null;
  };
};

export default function SettingsEntryScreen({ onBack }: SettingsEntryScreenProps = {}) {
  const elevation = useElevation();
  const colors = useThemeColors();
  // 0 on the standalone /settings route; the floating bar's height when this
  // hub is opened as Profile's drawer, inside the tabs (LOOP-328).
  const tabBarOverlap = useTabBarOverlap();
  const router = useRouter();
  // /settings is a root-stack screen, so tab routes open via useOpenInTabs,
  // not router.push (app/lib/openInTabs.ts: a push would duplicate the tabs).
  // In Profile's drawer this screen is INSIDE the Profile tab, and the helper
  // pushes onto that tab's stack instead of dismissing — dismissTo from here
  // replaced the Profile screen with the console, so Back jumped to another
  // tab. Back from the console returns to this drawer, like the drawer's other
  // links.
  const openInTabs = useOpenInTabs();
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;

  const orgs = useQuery({
    queryKey: orgKeys.mine(),
    queryFn: () => api.get<MyOrgsResponse>('/orgs/mine', { token }),
    enabled: !!token,
  });
  const me = useQuery({
    queryKey: userKeys.me(),
    queryFn: () => api.get<MeModeration>('/users/me', { token }),
    enabled: !!token,
  });
  const suspension = me.data?.user.suspension;

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
      <View className="flex-row items-center px-[20px] py-[12px]">
        {/* 44 box (app/lib/sizing.ts) for a bare 22pt arrow; the negative
            margins give back its extra size so the title doesn't move. */}
        <IconButton
          accessibilityLabel="Back"
          onPress={onBack ?? (() => router.back())}
          align="start"
          className="-my-[11px] -mr-[22px]"
        >
          <ArrowLeftIcon width={22} height={22} color={colors.ink} />
        </IconButton>
        <Text
          accessibilityRole="header"
          className="font-['Roboto-Flex'] ml-[12px] text-[20px] font-semibold text-lhlInk"
        >
          Account
        </Text>
      </View>

      <ScrollView
        className="flex-1 px-[20px] bg-lhlBackgroundColor"
        contentContainerStyle={{ paddingBottom: 40 + tabBarOverlap }}
      >
        {suspension ? (
          <View className="mb-[10px] gap-[10px] rounded-[12px] bg-lhlDestructiveSoft p-[14px]">
            <Text className="font-roboto-semibold text-[15px] text-lhlInk">
              Your account is suspended
            </Text>
            <Text className="font-roboto text-[14px] leading-[20px] text-lhlInk">
              {suspension.text}
            </Text>
            {suspension.review_requested ? (
              <Text className="font-roboto text-[14px] text-lhlInk">
                You asked for a review. A moderator will look at it.
              </Text>
            ) : (
              <ConsoleButton
                label="Ask for a review"
                grow={false}
                onPress={() => router.push('/settings/suspension')}
              />
            )}
          </View>
        ) : null}

        <Pressable
          accessibilityRole="button"
          onPress={() => router.push('/settings/preferences')}
          style={elevation.card}
          className="flex-row items-center justify-between rounded-[12px] border border-lhlMutedBorder bg-lhlSurface px-[14px] py-[14px]"
        >
          <View>
            <Text className="font-['Roboto-Flex'] text-[15px] font-semibold text-lhlInk">
              Settings
            </Text>
            <Text className="font-['Roboto-Flex'] mt-[2px] text-[11px] text-lhlSecondaryTextGrey">
              Customize your experience and manage your account.
            </Text>
          </View>
          <Text className="font-['Roboto-Flex'] text-[18px] text-lhlSecondaryTextGrey">›</Text>
        </Pressable>

        {/* Frame 471 (LOOP-180). Reachable from here as well as from the bell
            on a public org profile: this is where someone goes looking when an
            org they follow is being noisy, and they won't necessarily think to
            open that org's page first. */}
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push('/settings/followed-orgs')}
          style={elevation.card}
          className="mt-[10px] flex-row items-center justify-between rounded-[12px] border border-lhlMutedBorder bg-lhlSurface px-[14px] py-[14px]"
        >
          <View>
            <Text className="font-['Roboto-Flex'] text-[15px] font-semibold text-lhlInk">
              Followed organizations
            </Text>
            <Text className="font-['Roboto-Flex'] mt-[2px] text-[11px] text-lhlSecondaryTextGrey">
              Choose what the organizations you follow can notify you about.
            </Text>
          </View>
          <Text className="font-['Roboto-Flex'] text-[18px] text-lhlSecondaryTextGrey">›</Text>
        </Pressable>

        {me.data?.user.is_moderator ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push('/settings/moderation')}
            style={elevation.card}
            className="mt-[10px] flex-row items-center justify-between rounded-[12px] border border-lhlMutedBorder bg-lhlSurface px-[14px] py-[14px]"
          >
            <View>
              <Text className="font-roboto-semibold text-[15px] text-lhlInk">Moderation</Text>
              <Text className="mt-[2px] font-roboto text-[11px] text-lhlSecondaryTextGrey">
                Flagged accounts, appeals and posts that were held back.
              </Text>
            </View>
            <Text className="font-roboto text-[18px] text-lhlSecondaryTextGrey">›</Text>
          </Pressable>
        ) : null}

        {/* --- Manage Organizations --- */}
        <Text className="font-['Roboto-Flex'] mt-[24px] text-[15px] font-semibold text-lhlInk">
          Manage Organizations
        </Text>

        {orgs.isLoading ? (
          <ActivityIndicator className="mt-[16px]" color={colors.brand} />
        ) : (
          <View className="mt-[10px]">
            {orgs.data?.organizations.length === 0 ? (
              <Text className="font-['Roboto-Flex'] text-[12px] text-lhlSecondaryTextGrey">
                You’re not part of any organizations yet.
              </Text>
            ) : (
              orgs.data?.organizations.map((o) => (
                <View
                  key={o.id}
                  style={elevation.card}
                  className="mb-[10px] rounded-[12px] border border-lhlMutedBorder bg-lhlSurface px-[14px] py-[12px]"
                >
                  <View className="flex-row items-center">
                    <View className="h-[36px] w-[36px] rounded-full bg-lhlPlaceholderGrey" />
                    <View className="ml-[10px] flex-1 bg-lhlBackgroundColor">
                      <View className="flex-row items-center gap-[5px]">
                        <Text
                          numberOfLines={1}
                          className="font-['Roboto-Flex'] text-[14px] font-semibold text-lhlInk"
                        >
                          {o.name}
                        </Text>
                        {o.verified ? (
                          <Text
                            className="text-[12px] text-lhlAccent"
                            accessibilityLabel="Verified"
                          >
                            ✓
                          </Text>
                        ) : null}
                      </View>
                      <Text className="font-['Roboto-Flex'] mt-[2px] text-[11px] capitalize text-lhlSecondaryTextGrey">
                        {o.role} · {o.event_count} event{o.event_count === 1 ? '' : 's'}
                      </Text>
                    </View>
                  </View>

                  <View className="mt-[10px] flex-row gap-[8px]">
                    {/* "Manage" beside an event count means "manage these
                        events", so it opens the console on the Events tab
                        (LOOP-136) rather than the Members default. */}
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => openInTabs(`/org/${o.id}?tab=events`)}
                      // In-card buttons: compact + slop to 44 (app/lib/sizing.ts).
                      hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
                      className="min-h-control-sm flex-1 items-center justify-center rounded-full border border-lhlMutedBorder bg-lhlSurface"
                    >
                      <Text className="font-['Roboto-Flex'] text-control font-medium text-lhlInk">
                        Manage
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => openInTabs('/(tabs)/create')}
                      hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
                      className="min-h-control-sm flex-1 items-center justify-center rounded-full bg-lhlBurntOrange"
                    >
                      <Text className="font-['Roboto-Flex'] text-control font-semibold text-white">
                        + New Event
                      </Text>
                    </Pressable>
                  </View>
                </View>
              ))
            )}

            <Pressable
              accessibilityRole="button"
              onPress={() => router.push('/org/register')}
              className="mt-[6px] min-h-control items-center justify-center rounded-[12px] border border-dashed border-lhlMutedBorder bg-lhlSurfaceGrey py-[14px]"
            >
              <Text className="font-['Roboto-Flex'] text-control font-semibold text-lhlInk">
                + Register an Organization
              </Text>
            </Pressable>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
