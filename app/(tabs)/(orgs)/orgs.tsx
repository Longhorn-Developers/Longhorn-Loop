// The Orgs tab (LOOP-330): "Find your place".
//
// Figma: "Orgs - My Orgs Toggle" / "Orgs - Discover Toggle". A burnt-orange
// eyebrow, the "Organizations" title, then an underline toggle between
// My Orgs (the orgs you're on or follow, and what they have coming up) and
// Discover (the whole directory). The two panels live in components/orgs/;
// this screen is the header, the toggle and the one scroll view they share.
//
// A sideways swipe anywhere on the page switches between the two
// (lib/useSwipeSwitch.ts): swipe left for Discover, right for My Orgs. A tap
// on the toggle switches straight away and plays only the slide in.
//
// Discover stays mounted once visited rather than unmounting on every toggle,
// so a half-typed search or a "Show more"-expanded list survives a glance at
// My Orgs. My Orgs is kept mounted too, so switching back is instant.

import * as haptics from '@/app/lib/haptics';
import ProfileTabRow from '@/app/components/profile/ProfileTabRow';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import DiscoverPanel from '@/app/components/orgs/DiscoverPanel';
import MyOrgsPanel, { useMyOrgs } from '@/app/components/orgs/MyOrgsPanel';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { useOpenRegisterOrg, useRunsNoOrg } from '@/app/lib/registerOrg';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import { PAGE_HEADER, TYPE } from '@/app/lib/typography';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';
import { useSwipeSwitch } from '@/app/lib/useSwipeSwitch';
import { SafeAreaView } from 'react-native-safe-area-context';

type OrgsTab = 'mine' | 'discover';

export default function OrgsScreen() {
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;
  const [tab, setTab] = useState<OrgsTab>('mine');
  const [discoverVisited, setDiscoverVisited] = useState(false);
  // Same hook (and therefore the same cache entries) the panel reads, so the
  // tab count costs no extra request.
  const { rows } = useMyOrgs(token);
  const tabBarOverlap = useTabBarOverlap();
  const runsNoOrg = useRunsNoOrg(token);
  const openRegister = useOpenRegisterOrg();

  const select = (next: OrgsTab) => {
    if (next === 'discover') setDiscoverVisited(true);
    setTab(next);
  };

  // Discover sits to the right of My Orgs, as on the toggle, so swiping left
  // moves to it and swiping right comes back.
  const swipe = useSwipeSwitch({
    canSwipe: (direction) => (direction === -1 ? tab === 'mine' : tab === 'discover'),
    onSwitch: (direction) => select(direction === -1 ? 'discover' : 'mine'),
    // Looser than the defaults (and much looser than Explore's list/map
    // swipe): nothing on this page uses sideways drags except the chip row,
    // so a short, slightly diagonal swipe is enough to switch.
    activateAfter: 12,
    commitFraction: 0.15,
    commitVelocity: 400,
    failAfterY: 24,
  });
  const onToggle = (next: OrgsTab) => {
    if (next === tab) return;
    swipe.slideTo(next === 'discover' ? -1 : 1);
  };

  // Deep link from Home's "Orgs For You" -> "See all": `?view=discover` opens
  // the directory. The tab stays mounted, so initial state never sees the param
  // on a second visit; apply it here, then clear it so a later tab switch
  // doesn't re-apply it and pin the user to Discover.
  const router = useRouter();
  const { view } = useLocalSearchParams<{ view?: string }>();
  useEffect(() => {
    if (view === 'discover') {
      setDiscoverVisited(true);
      setTab('discover');
      router.setParams({ view: undefined });
    }
  }, [view, router]);

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <GestureDetector gesture={swipe.gesture}>
          <ScrollView
            className="flex-1"
            contentContainerStyle={{ paddingBottom: 32 + tabBarOverlap }}
            keyboardShouldPersistTaps="handled"
          >
            <View className="px-[20px]">
              <View
                // 18: the selected tab below is filled, so at 8 it crowded the title.
                className="pb-[18px]"
                style={{ paddingTop: PAGE_HEADER.top, gap: PAGE_HEADER.eyebrowGap }}
              >
                {/* Home's page header (app/lib/typography.ts): brand, not accent, for
                the eyebrow, and the 32pt Bold title, so every tab opens the same. */}
                <Text style={TYPE.pageEyebrow} className="text-lhlAccent">
                  FIND YOUR PLACE
                </Text>
                {/* Wraps, so with large text or on a narrow phone the pill drops
                    under the title instead of squeezing it. */}
                <View className="flex-row flex-wrap items-center justify-between gap-x-[12px] gap-y-[8px]">
                  <Text accessibilityRole="header" style={TYPE.pageTitle} className="text-lhlInk">
                    Organizations
                  </Text>
                  {/* Officers register another org from Manage instead. */}
                  {runsNoOrg ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Register an organization you run"
                      hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
                      onPress={() => openRegister()}
                      className="min-h-control-sm justify-center rounded-full bg-lhlBrandTint px-[14px]"
                    >
                      <Text className="font-roboto text-control text-lhlAccent">+ Register</Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
              <ProfileTabRow<OrgsTab>
                tabs={[
                  { key: 'mine', label: 'My Orgs', count: token ? rows.length : undefined },
                  { key: 'discover', label: 'Discover' },
                ]}
                value={tab}
                onChange={onToggle}
                highlight
              />
            </View>

            {/* Only the panels slide; the header and toggle stay put. */}
            <Animated.View style={swipe.style}>
              {/* Both panels stay mounted once shown and are hidden, not
                  removed, so a swipe back is a re-show rather than a rebuild;
                  rebuilding My Orgs on every return was part of the hitch as
                  it slid in. */}
              <View style={{ display: tab === 'mine' ? 'flex' : 'none' }}>
                <MyOrgsPanel
                  token={token}
                  // Its own tick: this button used to get one from the slide's
                  // completion, which a tap no longer waits for (useSwipeSwitch).
                  onDiscover={() => {
                    haptics.select();
                    onToggle('discover');
                  }}
                />
              </View>
              {discoverVisited ? (
                <View style={{ display: tab === 'discover' ? 'flex' : 'none' }}>
                  <DiscoverPanel token={token} />
                </View>
              ) : null}
            </Animated.View>
          </ScrollView>
        </GestureDetector>
      </GestureHandlerRootView>
    </SafeAreaView>
  );
}
