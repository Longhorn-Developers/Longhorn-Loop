// "Do you run this org?" on an org page nobody has claimed yet. The page shows it
// only while the org is unverified and has no officers, so it disappears for
// everyone as soon as someone claims the org. It opens the registration form with
// this org already picked.

import { useElevation } from '@/app/lib/elevation';
import { useThemeColors } from '@/app/lib/themeColors';
import ChevronRightIcon from '@/assets/images/chevron-right.svg';
import React from 'react';
import { Pressable, Text, View } from 'react-native';

export default function ClaimOrgCard({ onPress }: { onPress: () => void }) {
  const elevation = useElevation();
  const colors = useThemeColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Do you run this org? Claim it to post events and manage members."
      onPress={onPress}
      // Same shell as OfficerSummaryCard, which takes this spot once you run the org.
      className="flex-row items-center gap-[12px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface px-[16px] py-[12px]"
      style={elevation.card}
    >
      <View className="flex-1 gap-[2px]">
        <Text className="font-roboto-semibold text-[16px] leading-[19px] text-lhlInk">
          Do you run this org?
        </Text>
        <Text className="font-roboto text-[13px] leading-[17px] text-lhlSecondaryTextGrey">
          Claim it to post events and manage members.
        </Text>
        <Text className="font-roboto-semibold mt-[4px] text-control text-lhlAccent">
          Claim this org
        </Text>
      </View>
      <ChevronRightIcon width={18} height={18} color={colors.inkSecondary} />
    </Pressable>
  );
}
