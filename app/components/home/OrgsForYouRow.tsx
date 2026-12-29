// Home's "Orgs For You": a sideways row of org cards, each with its own Follow
// button, so following one is a single tap without leaving Home.
//
// WHERE THE ORGS COME FROM. There is no recommender: this is GET /orgs/search
// sorted by `trending` (most new followers in the last 7 days). That is "popular
// right now", not "matched to your interests" — the row is titled "for you"
// ahead of the data being able to back that up. When an interest-based source
// exists, only `queryFn` below changes.
//
// FOLLOW STATE. /orgs/search returns `is_following` for the signed-in viewer,
// so a card starts as "Following" for an org they already follow. A Worker
// that predates that field leaves it undefined, which reads as "Follow".
//
// A TOGGLE, OPTIMISTIC, AND KEPT IN THE QUERY CACHE. Tapping Follow follows;
// tapping Following unfollows. This was follow-only at first (a second tap was
// a no-op), but people expect the button to work both ways, and having to go
// to the org's profile page to undo a mis-tap was the complaint.
//
// The new state is written into this row's cached search response, not into
// component state. Component state reset whenever the card was recycled or Home
// remounted, so a followed org could flip back to "Follow" on its own. The
// cache survives both, and the server's `is_following` takes over on the next
// refetch. The follower count moves with it. If a write fails, the card goes
// back to its previous state. A followed card stays in the row until the next
// refetch rather than vanishing under the user's thumb.

import { HEADER_GAP, SECTION_GAP } from '@/app/components/home/layout';
import SectionHeader from '@/app/components/SectionHeader';
import { api } from '@/app/lib/api';
import { cardLabel, NESTED_CONTROL_A11Y } from '@/app/lib/cardA11y';
import { type Elevation, useElevation } from '@/app/lib/elevation';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors, type ThemeColors } from '@/app/lib/themeColors';
import { useOrgFollow } from '@/app/lib/useOrgFollow';
import FollowCheckIcon from '@/assets/images/check-selected.svg';
import FollowersIcon from '@/assets/images/followers.svg';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import React, { useMemo } from 'react';
import { FlatList, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import * as haptics from '@/app/lib/haptics';

interface OrgForYou {
  id: number;
  name: string;
  profile_picture: string | null;
  category: string | null;
  follower_count: number;
  /** The viewer follows this org. Absent from older Workers. */
  is_following?: boolean;
}

interface OrgsForYouResponse {
  organizations: OrgForYou[];
}

const ROW_SIZE = 10;

/** 1234 -> "1.2k"; small numbers are shown as they are. */
function formatCount(n: number): string {
  if (n < 1000) return String(n);
  const k = Math.round(n / 100) / 10;
  return `${k % 1 === 0 ? k.toFixed(0) : k.toFixed(1)}k`;
}

function OrgCard({ org, token }: { org: OrgForYou; token: string | null }) {
  const colors = useThemeColors();
  const elevation = useElevation();
  const styles = useMemo(() => makeStyles(colors, elevation), [colors, elevation]);
  const router = useRouter();
  const queryClient = useQueryClient();

  // Read from the cached row (see the header), so it survives remounts.
  const following = org.is_following ?? false;

  // Writes this org's follow state, and the matching follower count, into the
  // cached row. Used for the optimistic flip and to undo it on failure.
  const setCachedFollowing = (next: boolean) => {
    queryClient.setQueryData<OrgsForYouResponse>(orgKeys.forYou(), (old) =>
      old
        ? {
            ...old,
            organizations: old.organizations.map((o) =>
              o.id === org.id && (o.is_following ?? false) !== next
                ? {
                    ...o,
                    is_following: next,
                    follower_count: Math.max(0, o.follower_count + (next ? 1 : -1)),
                  }
                : o,
            ),
          }
        : old,
    );
  };

  const follow = useOrgFollow(org.id, token);

  // Most orgs have no category (every scraped row), so the line is often just
  // the follower count.
  const meta = org.category ?? '';

  const toggleFollow = () => {
    // The Follow button is disabled while a write is in flight (see below);
    // the screen-reader action has no disabled state of its own, so it gets
    // the same guard here.
    if (follow.isPending) return;
    const next = !following;
    haptics.tap();
    setCachedFollowing(next);
    // Per-call callbacks, not the hook's options: by the time either
    // runs, `following` has already re-rendered as `next`, so the undo
    // has to come from this tap's own value.
    follow.mutate(next, {
      // Settle on what the server says it did (normally `next` already).
      onSuccess: ({ following: confirmed }) => setCachedFollowing(confirmed),
      onError: () => setCachedFollowing(!next),
    });
  };

  return (
    <Pressable
      // One screen-reader stop per card: name, category, follower count and
      // follow state, with Follow / Unfollow as a custom action. VoiceOver
      // can't reach a button nested inside an accessible Pressable, so the
      // Follow button was unreachable from the card (see lib/cardA11y.ts).
      accessibilityRole="button"
      accessibilityLabel={cardLabel(
        org.name,
        meta,
        `${formatCount(org.follower_count)} ${org.follower_count === 1 ? 'follower' : 'followers'}`,
        following && 'Following',
      )}
      accessibilityHint="Opens organization profile"
      accessibilityActions={[{ name: 'follow', label: following ? 'Unfollow' : 'Follow' }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'follow') toggleFollow();
      }}
      onPress={() => router.push(`/org/${org.id}/profile`)}
      style={styles.card}
    >
      {org.profile_picture ? (
        <Image
          accessible={false}
          importantForAccessibility="no"
          source={{ uri: org.profile_picture }}
          style={styles.logo}
        />
      ) : (
        <View style={[styles.logo, styles.logoFallback]}>
          {/* theme-exempt: initial sits on the brand-coloured fill */}
          <Text style={{ color: '#fff', fontSize: 22, fontWeight: '700' }}>
            {org.name[0]?.toUpperCase() ?? '?'}
          </Text>
        </View>
      )}

      {/* Two lines reserved even for a short name, so the Follow buttons line up
          across cards of different name lengths. */}
      <Text style={styles.name} numberOfLines={2}>
        {org.name}
      </Text>

      <View style={styles.meta}>
        {meta ? (
          <Text style={styles.metaText} numberOfLines={1}>
            {meta} ·
          </Text>
        ) : null}
        <FollowersIcon width={13} height={13} color={colors.inkMuted} />
        <Text style={styles.metaText}>{formatCount(org.follower_count)}</Text>
      </View>

      <Pressable
        // Still labelled for web, where it stays a focusable control; hidden
        // from VoiceOver/TalkBack, which get it as the card's 'follow' action.
        accessibilityRole="button"
        accessibilityLabel={following ? `Unfollow ${org.name}` : `Follow ${org.name}`}
        accessibilityState={{ selected: following, disabled: follow.isPending }}
        {...NESTED_CONTROL_A11Y}
        // Disabled while a write is in flight so a quick double tap can't send
        // follow and unfollow out of order.
        disabled={follow.isPending}
        // No stopPropagation: unlike the bookmark buttons this one never had
        // it, and doesn't need it — a nested Pressable becomes the touch
        // responder, so the card's onPress doesn't fire on native. On web,
        // RNW's PressResponder stops the click at the innermost Pressable.
        onPress={toggleFollow}
        // Compact in-card button (app/lib/sizing.ts): 36 drawn, slop to 44. It
        // was ~33 with none; the slop lands in the card's own padding.
        hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
        // Brand fill while unfollowed; once followed, the shared "Following"
        // chip (tint, brand border, accent label, check) the org page uses.
        style={[styles.followButton, following ? styles.followButtonActive : null]}
      >
        {following ? <FollowCheckIcon width={12} height={9} color={colors.accent} /> : null}
        <Text
          // Shrinks to fit: "Following" at a large text size is wider than the button.
          numberOfLines={1}
          adjustsFontSizeToFit
          style={[styles.followText, following ? { color: colors.accent } : null]}
        >
          {following ? 'Following' : 'Follow'}
        </Text>
      </Pressable>
    </Pressable>
  );
}

export default function OrgsForYouRow({ token }: { token: string | null }) {
  const router = useRouter();

  const orgsQuery = useQuery({
    queryKey: orgKeys.forYou(),
    queryFn: () =>
      api.get<OrgsForYouResponse>(`/orgs/search?sort=trending&limit=${ROW_SIZE}`, { token }),
    // The endpoint is auth-gated.
    enabled: !!token,
    staleTime: 60_000,
  });

  const orgs = orgsQuery.data?.organizations ?? [];
  // Nothing to offer, still loading, or the request failed: no row at all. A
  // recommendation row that shows an error or a skeleton is worse than the page
  // simply being one section shorter.
  if (orgs.length === 0) return null;

  return (
    <View style={{ marginBottom: SECTION_GAP }}>
      <SectionHeader
        title="Orgs for You"
        // The whole list, in Home's own stack like the events See all
        // (view-all.tsx, section=orgs), laid out as the Orgs tab's Your Orgs
        // rows. It used to jump to the Orgs tab's Discover panel, which left
        // Home and showed a different list from the row.
        onViewAll={() =>
          router.push({
            pathname: '/view-all' as any,
            params: { section: 'orgs', title: 'Orgs for You' },
          })
        }
        style={{ paddingHorizontal: 20, marginBottom: HEADER_GAP }}
      />
      <FlatList
        data={orgs}
        horizontal
        showsHorizontalScrollIndicator={false}
        // A horizontal list clips at its own bounds, which would cut off the
        // cards' elevation.card shadow. Pad for it and give the space back with
        // a negative margin so the row's spacing is unchanged.
        contentContainerStyle={{ paddingHorizontal: 20, paddingVertical: 6, gap: 12 }}
        style={{ marginVertical: -6 }}
        keyExtractor={(o) => String(o.id)}
        renderItem={({ item }) => <OrgCard org={item} token={token} />}
      />
    </View>
  );
}

const makeStyles = (c: ThemeColors, elevation: Elevation) =>
  StyleSheet.create({
    card: {
      width: 116,
      alignItems: 'center',
      backgroundColor: c.surface,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: c.borderSoft,
      paddingHorizontal: 10,
      paddingTop: 14,
      paddingBottom: 12,
      ...elevation.card,
    },
    logo: {
      width: 64,
      height: 64,
      borderRadius: 32,
    },
    logoFallback: {
      backgroundColor: c.brand,
      alignItems: 'center',
      justifyContent: 'center',
    },
    name: {
      fontFamily: 'Roboto-Flex-SemiBold',
      fontSize: 14,
      lineHeight: 18,
      color: c.ink,
      textAlign: 'center',
      marginTop: 10,
      minHeight: 36,
    },
    meta: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 3,
      // Bounded by the card, so a long category at a large text size ends in an
      // ellipsis instead of running over the card's edge. It borrows 6 of the
      // card's 10 side padding, which is what "Technology" needs at normal size.
      alignSelf: 'stretch',
      marginHorizontal: -6,
      marginTop: 6,
      marginBottom: 10,
    },
    metaText: {
      fontFamily: 'Roboto-Flex',
      fontSize: 13,
      color: c.inkMuted,
      flexShrink: 1,
    },
    followButton: {
      alignSelf: 'stretch',
      flexDirection: 'row',
      justifyContent: 'center',
      gap: 6,
      alignItems: 'center',
      borderRadius: 8,
      borderWidth: 1,
      borderColor: c.brand,
      backgroundColor: c.brand,
      minHeight: CONTROL_HEIGHT.compact,
      // Pinned to the card's bottom edge. The row stretches every card to the
      // tallest one, so the buttons stay level even when large text makes one
      // card's name or category taller than the rest.
      marginTop: 'auto',
    },
    followButtonActive: {
      borderColor: c.brand,
      backgroundColor: c.brandTint,
    },
    followText: {
      fontFamily: 'Roboto-Flex-SemiBold',
      fontSize: 14,
      flexShrink: 1,
      color: '#FFFFFF', // theme-exempt: label on the filled brand button
    },
  });
