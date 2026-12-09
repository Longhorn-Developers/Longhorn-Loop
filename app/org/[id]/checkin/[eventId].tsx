// Live check-in for one event — placeholder route (LOOP-361).
//
// The console's Overview card and the Events tab's Upcoming card both carry an
// "Open check-in" button (Figma 10463:35484 / 10463:41185), and they need a
// destination that exists now. The real screen — the rotating door QR, the
// attendee list and manual check-in (Figma "Live Check-in" 10463:41625 and
// the QR overlay 10463:41788) — is LOOP-363's client half, built on the
// /events/:id/checkin-qr and /attendance endpoints that already exist. This
// file is the route it will fill in, so the buttons do not have to change.

import { useThemeColors } from '@/app/lib/themeColors';
import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import { useRouter } from 'expo-router';
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

export default function EventCheckinScreen() {
  const colors = useThemeColors();
  const router = useRouter();

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
      <View className="flex-row items-center gap-[14px] px-[20px] py-[12px]">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          hitSlop={12}
          onPress={() => router.back()}
        >
          <ArrowLeftIcon width={22} height={22} color={colors.ink} />
        </Pressable>
        <Text className="font-roboto-semibold text-[19px] text-lhlInk">Check-in</Text>
      </View>
      <View className="flex-1 items-center justify-center px-[30px]">
        <Text className="font-roboto-semibold text-center text-[16px] text-lhlInk">
          Live check-in is coming soon
        </Text>
        <Text className="font-roboto mt-[4px] text-center text-[14px] text-lhlSecondaryTextGrey">
          You’ll open the door QR and check people in from here.
        </Text>
      </View>
    </SafeAreaView>
  );
}
