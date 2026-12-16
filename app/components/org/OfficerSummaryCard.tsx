// The officer summary card on the org page (Figma "Org Page" officer view,
// 10463:39258): "You're an admin" over "2 join requests · 1 point review",
// with a chevron into the console.
//
// Calls that are not obvious from the markup:
//
// 1. IT READS GET /orgs/:orgId/overview, the console Overview's own request
//    (LOOP-381), under the same query key. The counts therefore come from
//    lib/orgAttention.ts, the one place that decides what "needs attention"
//    means, and opening the console after seeing the card is a cache hit --
//    the card and the console can never show different numbers.
//
// 2. JOIN REQUESTS ARE ADMIN-ONLY. The server reports join_requests as null
//    for editors (only admins can approve them, LOOP-336), so an editor's card
//    simply has no join segment rather than a "0 join requests" they can't act
//    on. Point reviews are the whole team's (LOOP-373).
//
// 3. WHERE THE TAP GOES. With exactly one kind of thing waiting, straight to
//    it (the People tab's Requests segment, or the point-review queue), the
//    same destinations My Orgs' attention rows use. Otherwise -- both waiting,
//    or nothing -- the console's Overview, which lists everything.
//
// 4. THE ROLE COMES FROM THE PROFILE RESPONSE (`role`), not the overview, so
//    the title renders immediately and only the counts line waits. If the
//    overview fails (an older Worker without the route) the card still says
//    the role and still opens the console; it just has no counts.

import { api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import ChevronRightIcon from '@/assets/images/chevron-right.svg';
import { useQuery } from '@tanstack/react-query';
import { useRouter, type Href } from 'expo-router';
import React from 'react';
import { Pressable, Text, View } from 'react-native';

/** GET /orgs/:orgId/overview, only the parts this card reads. */
interface OverviewCounts {
  join_requests: { pending: number } | null;
  point_requests: { pending: number };
}

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** "2 join requests · 1 point review", "Nothing waiting on you", or null while loading. */
export function officerSummaryLine(counts: OverviewCounts | undefined): string | null {
  if (!counts) return null;
  const joins = counts.join_requests?.pending ?? 0;
  const points = counts.point_requests.pending;
  const parts = [
    joins > 0 ? plural(joins, 'join request') : null,
    points > 0 ? plural(points, 'point review') : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : 'Nothing waiting on you';
}

/** Where a tap goes: see note 3. */
export function officerSummaryHref(orgId: number, counts: OverviewCounts | undefined): Href {
  const joins = counts?.join_requests?.pending ?? 0;
  const points = counts?.point_requests.pending ?? 0;
  if (joins > 0 && points === 0) return `/org/${orgId}?tab=people&segment=requests`;
  if (points > 0 && joins === 0) return `/org/${orgId}/point-requests`;
  return `/org/${orgId}`;
}

export default function OfficerSummaryCard({
  orgId,
  role,
  token,
}: {
  orgId: number;
  role: 'admin' | 'editor';
  token: string | null;
}) {
  const elevation = useElevation();
  const colors = useThemeColors();
  const router = useRouter();
  const overview = useQuery({
    queryKey: orgKeys.overview(orgId),
    queryFn: () => api.get<OverviewCounts>(`/orgs/${orgId}/overview`, { token }),
    enabled: !!token && Number.isFinite(orgId),
    retry: false,
  });

  const title = role === 'admin' ? 'You’re an admin' : 'You’re an editor';
  const line = officerSummaryLine(overview.data);
  const waiting =
    (overview.data?.join_requests?.pending ?? 0) + (overview.data?.point_requests.pending ?? 0);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}${line ? `. ${line}` : ''}. Open the console`}
      onPress={() => router.push(officerSummaryHref(orgId, overview.data))}
      className="min-h-[61px] flex-row items-center gap-[12px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface px-[16px] py-[12px]"
      style={elevation.card}
    >
      <View className="flex-1 gap-[2px]">
        <Text
          numberOfLines={1}
          className="font-roboto-semibold text-[16px] leading-[19px] text-lhlInk"
        >
          {title}
        </Text>
        {line ? (
          <Text
            numberOfLines={1}
            className={`font-roboto text-[13px] leading-[16px] ${
              waiting > 0 ? 'text-lhlAccent' : 'text-lhlSecondaryTextGrey'
            }`}
          >
            {line}
          </Text>
        ) : null}
      </View>
      <ChevronRightIcon width={18} height={18} color={colors.inkSecondary} />
    </Pressable>
  );
}
