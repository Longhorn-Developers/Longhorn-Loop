// The member's YOUR STATUS card (LOOP-380), in its two frames:
//
//   page    "Org Page · Your status" 10463:39675 -- 12pt eyebrow; a 12pt
//           medal 10 from the 20pt tier name and "185 pts" 16pt orange; the
//           8pt bar on the warm groove with "65 pts to Gold" 12pt 4 below;
//           Request points (tint) | How it works (outline), 36pt, 8 apart
//   screen  "Your Points" 10463:39803 -- the eyebrow row adds the org's name;
//           the medal sits 8 from the name and the total is 20pt; the bar's
//           track is light orange and its caption 14pt, 8 below; one 45pt
//           Request points button
//
// Both are a 16-radius white card, p16, with 12 between rows. Progress is
// toward the NEXT tier from the start of the current one (the frame's 200 of
// 330 for 185 pts between Silver 100 and Gold 250), and full at the top tier.

import { useElevation } from '@/app/lib/elevation';
import { ConsoleBar, ConsoleButton } from '@/app/components/org/console/ConsoleUi';
import { TIER_DOT, tierTone, type MyPointsResponse } from '@/app/components/org/points/pointsTypes';
import React from 'react';
import { Text, View } from 'react-native';

export function progressToNext(me: MyPointsResponse): number {
  if (!me.next_tier) return 1;
  const floor = me.tier?.min_points ?? 0;
  const span = me.next_tier.min_points - floor;
  return span > 0 ? (me.points - floor) / span : 0;
}

export function nextTierLine(me: MyPointsResponse): string {
  return me.next_tier
    ? `${me.next_tier.points_to_next} pts to ${me.next_tier.name}`
    : 'Top tier reached';
}

export default function PointsStatusCard({
  me,
  variant,
  orgName,
  onRequest,
  onHowItWorks,
}: {
  me: MyPointsResponse;
  variant: 'page' | 'screen';
  orgName?: string;
  onRequest: () => void;
  onHowItWorks?: () => void;
}) {
  const elevation = useElevation();
  const page = variant === 'page';
  const tone = tierTone(me.tier?.id, me.tiers);
  return (
    <View
      className="gap-[12px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface p-[16px]"
      style={elevation.card}
    >
      <View className="flex-row items-center justify-between gap-[8px]">
        <Text className="font-roboto-semibold text-[12px] text-lhlAccent">YOUR STATUS</Text>
        {!page && orgName ? (
          <Text
            numberOfLines={1}
            className="font-roboto shrink text-[14px] text-lhlSecondaryTextGrey"
          >
            {orgName}
          </Text>
        ) : null}
      </View>

      <View className="flex-row items-center justify-between gap-[8px]">
        <View className={`shrink flex-row items-center ${page ? 'gap-[10px]' : 'gap-[8px]'}`}>
          <View className={`h-[12px] w-[12px] rounded-full ${TIER_DOT[tone]}`} />
          <Text numberOfLines={1} className="font-roboto-semibold shrink text-[20px] text-lhlInk">
            {me.tier?.name ?? 'No tier yet'}
          </Text>
        </View>
        <Text
          className={`font-roboto-semibold ${page ? 'text-[16px]' : 'text-[20px]'} text-lhlAccent`}
        >
          {me.points} pts
        </Text>
      </View>

      <View className={page ? 'gap-[4px]' : 'gap-[8px]'}>
        <View className="flex-row">
          <ConsoleBar
            ratio={progressToNext(me)}
            trackClass={page ? 'bg-lhlFillWarm' : 'bg-lhlBrandTint'}
          />
        </View>
        <Text
          className={`font-roboto ${page ? 'text-[12px]' : 'text-[14px]'} text-lhlSecondaryTextGrey`}
        >
          {nextTierLine(me)}
        </Text>
      </View>

      {page ? (
        <View className="flex-row gap-[8px]">
          <ConsoleButton label="Request points" variant="tint" onPress={onRequest} />
          {onHowItWorks ? <ConsoleButton label="How it works" onPress={onHowItWorks} /> : null}
        </View>
      ) : (
        <View className="flex-row">
          <ConsoleButton
            label="Request points"
            variant="primary"
            size="large"
            onPress={onRequest}
          />
        </View>
      )}
    </View>
  );
}
