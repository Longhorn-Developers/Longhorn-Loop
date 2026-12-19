import * as haptics from '@/app/lib/haptics';
import CreateStepHeader from '@/app/components/create-event/CreateStepHeader';
import { FieldError, RequiredMark } from '@/app/components/create-event/RequiredField';
import { useCreateEvent } from '@/app/context/CreateEventContext';
import type { DiscoveryBucketId } from '@/app/context/CreateEventContext';
import { type Elevation, useElevation } from '@/app/lib/elevation';
import { INTEREST_CATEGORIES } from '@/app/lib/interestCategories';
import type { ThemeColors } from '@/app/lib/themeColors';
import { useThemeColors } from '@/app/lib/themeColors';
import { useBucketColors } from '@/app/lib/bucketColors';
import CheckIcon from '@/assets/images/check-selected.svg';
import React, { useState, useMemo } from 'react';
import { SafeAreaView, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

const DEFAULT_ICON_SIZE = { width: 22, height: 22 };

/**
 * The order a POSTER sees the buckets in (LOOP-268: "reorder so the more
 * relevant buckets are at the top").
 *
 * Deliberately local rather than a reorder of shared/taxonomy.ts. Taxonomy
 * order is also onboarding's interest-picker order and the order classifier
 * output is written in; what a student browsing interests should see first is
 * not the same question as what a club posting an event most often is. Most
 * in-app posts are org meetings, info sessions, socials and career events, so
 * those lead; the niche buckets trail.
 *
 * Any bucket missing from this list still renders, after the listed ones, in
 * taxonomy order -- so adding a bucket to the taxonomy can't silently hide it
 * from the create flow.
 */
const POSTER_BUCKET_ORDER = [
  'social',
  'education',
  'tech',
  'food',
  'sports',
  'performing',
  'arts',
  'gaming',
  'outdoors',
  'spirituality',
  'nightlife',
  'travel',
];

function posterRank(id: string): number {
  const index = POSTER_BUCKET_ORDER.indexOf(id);
  return index === -1 ? POSTER_BUCKET_ORDER.length : index;
}

// Derived from the shared interestCategories.ts. Array.prototype.sort is
// stable, so unlisted buckets keep their taxonomy order among themselves.
const BUCKETS = [...INTEREST_CATEGORIES]
  .sort((a, b) => posterRank(a.id) - posterRank(b.id))
  .map((c) => ({
    id: c.id as DiscoveryBucketId,
    title: c.label,
    description: c.description,
    Icon: c.icon,
    iconSize: DEFAULT_ICON_SIZE,
  }));

export default function DiscoveryBucket() {
  const elevation = useElevation();
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors, elevation), [colors, elevation]);
  const bucketColors = useBucketColors();
  const { data, update, goNext } = useCreateEvent();
  const selectedId = data.discoveryBucket;
  const canContinue = selectedId !== null;

  /**
   * Set by a Continue press, never by selecting. Marking the step red before
   * anyone has tried to leave it is scolding them for not having started.
   */
  const [attempted, setAttempted] = useState(false);

  const onContinue = () => {
    if (!canContinue) {
      setAttempted(true);
      return;
    }
    goNext();
  };

  // Tapping the selected bucket clears it. Without this there was no way back
  // to "nothing chosen" once you had touched anything — you could change your
  // mind about which bucket, but not about having one.
  const onBucketPress = (id: DiscoveryBucketId) => {
    const wasSelected = id === data.discoveryBucket;
    update({
      discoveryBucket: wasSelected ? null : id,
      // Step 3's tag list is derived from the bucket's category, so any change
      // — including clearing it — invalidates whatever was picked there.
      interestTags: [],
    });
  };

  /**
   * Continue moves rather than duplicating.
   *
   * With nothing chosen it sits at the end of the list, where it reads as the
   * last thing on the page and does not cover a bucket you are still scrolling
   * to. Once you choose one it pins above the tab bar, because at that point it
   * is the only thing left to do and you should not have to scroll back down to
   * find it. Deselecting sends it back.
   */
  const continueButton = (
    <TouchableOpacity
      onPress={() => {
        haptics.tap();
        onContinue();
      }}
      activeOpacity={0.85}
      // NOT disabled: a disabled button cannot explain itself.
      accessibilityRole="button"
      accessibilityState={{ disabled: !canContinue }}
      style={[styles.continueButton, canContinue && styles.continueButtonEnabled]}
    >
      <Text style={[styles.continueText, canContinue && styles.continueTextEnabled]}>Continue</Text>
    </TouchableOpacity>
  );

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          // Clear the pinned bar so the last bucket is never trapped behind it.
          canContinue && styles.scrollWithPinnedFooter,
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        // Step 2 alone pins its header. It is the only step with a list long
        // enough to scroll — twelve buckets, roughly 940pt against a ~600pt
        // window — so it is the only one where the pills and the back arrow
        // leave the screen at all. The other steps fit, and pinning there would
        // spend height to solve nothing.
        //
        // The whole block sticks, not just the pills: a progress bar floating
        // free of the "STEP 2 OF 5" that explains it reads as decoration, and
        // losing the back arrow mid-scroll is worse than losing the pills.
        stickyHeaderIndices={[0]}
      >
        <View style={styles.stickyHeader}>
          <CreateStepHeader title="Choose a Discovery Bucket" />
        </View>

        <Text style={[styles.instruction, styles.gutter]}>
          Buckets help your event reach the right audience.
          <RequiredMark />
        </Text>

        <View style={styles.gutter}>
          <FieldError show={attempted && !canContinue} message="Pick one bucket to continue." />
        </View>

        <View style={[styles.bucketList, styles.gutter]}>
          {BUCKETS.map((bucket) => {
            const isSelected = bucket.id === selectedId;
            const { Icon, iconSize } = bucket;
            // The bucket's own tile, selected or not: it is the bucket's colour
            // (and the one step 3 shows), not a selection marker.
            const tint = bucketColors(bucket.id);
            return (
              <TouchableOpacity
                key={bucket.id}
                activeOpacity={0.85}
                accessibilityRole="radio"
                accessibilityState={{ selected: isSelected }}
                accessibilityLabel={`${bucket.title}. ${bucket.description}`}
                onPress={() => {
                  haptics.select();
                  onBucketPress(bucket.id);
                }}
                style={[styles.bucketCard, isSelected && styles.bucketCardSelected]}
              >
                <View style={[styles.avatar, { backgroundColor: tint.tile }]}>
                  <Icon width={iconSize.width} height={iconSize.height} color={tint.icon} />
                </View>
                <View style={styles.bucketText}>
                  <Text style={styles.bucketTitle}>{bucket.title}</Text>
                  <Text style={styles.bucketDescription}>{bucket.description}</Text>
                </View>
                {/* Step 1's check, in a fixed 24pt slot that is there even
                    when empty: the text column stops at the slot, so a long
                    description wraps before the check instead of running under
                    it, and selecting a row never reflows its text. */}
                <View style={styles.checkSlot}>
                  {isSelected && <CheckIcon width={19} height={14} color={colors.accent} />}
                </View>
              </TouchableOpacity>
            );
          })}
        </View>

        {!canContinue && <View style={[styles.inlineFooter, styles.gutter]}>{continueButton}</View>}
      </ScrollView>

      {canContinue && <View style={styles.pinnedFooter}>{continueButton}</View>}
    </SafeAreaView>
  );
}

const makeStyles = (c: ThemeColors, elevation: Elevation) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: c.background,
    },
    scroll: {
      paddingTop: 8,
      paddingBottom: 40,
    },
    // Opaque and full-bleed. Sticky headers are transparent by default, and
    // the horizontal padding has to live here rather than on the scroll
    // container — inset by 20pt, cards would show through the gutters as they
    // pass underneath.
    //
    // paddingBottom 24 is the Figma's title-to-subtitle gap (Frame 419 at y=93
    // under a 69pt title block), so the subtitle starts where the design puts
    // it while the header is at rest.
    stickyHeader: {
      backgroundColor: c.background,
      paddingHorizontal: 20,
      paddingBottom: 24,
    },
    // Button height + its padding, so the list can still be scrolled clear of
    // the pinned bar.
    scrollWithPinnedFooter: {
      paddingBottom: 108,
    },
    gutter: {
      paddingHorizontal: 20,
    },
    // Continue 11 under the last bucket (y=802 against a list ending at 791).
    inlineFooter: {
      marginTop: 11,
    },
    pinnedFooter: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      paddingHorizontal: 20,
      paddingTop: 12,
      paddingBottom: 16,
      backgroundColor: c.background,
      borderTopWidth: 1,
      borderTopColor: c.divider,
    },
    // LOOP-397, Figma "Create · 2 Discovery bucket". The subtitle's frame is
    // 32 tall around a single 16pt line, and the list starts 9 below that
    // frame (y=264 against 125 + 130 - 0 + 9).
    instruction: {
      fontSize: 14,
      color: c.ink,
      lineHeight: 16,
      minHeight: 32,
    },
    // Rows at least 60 tall, 12 apart (Frame 420 at y=77).
    bucketList: {
      marginTop: 9,
      gap: 12,
    },
    bucketCard: {
      flexDirection: 'row',
      alignItems: 'center',
      // 10 top and bottom so two-line descriptions get air instead of
      // touching the edge (the row used to be exactly 65 with no vertical
      // padding); minHeight 60 keeps one-line rows a touch under the Figma's
      // 65 now that the copy has its own room.
      gap: 16,
      minHeight: 60,
      paddingVertical: 10,
      paddingLeft: 16,
      paddingRight: 12,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
      ...elevation.card,
    },
    // Same selected look as step 1's poster rows (WhosPosting.tsx
    // posterCardSelected): brand edge on the soft brand fill, text unchanged,
    // so the two pick-one steps read as one control. Was a solid brand fill
    // with white text, which looked like a different component from step 1.
    // With step 1's checkmark too. (Its role is still radio, and only one row
    // can hold the check at a time.)
    bucketCardSelected: {
      borderColor: c.brand,
      backgroundColor: c.brandSoft,
    },
    avatar: {
      width: 38,
      height: 36,
      borderRadius: 10,
      backgroundColor: c.surfaceMuted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    // flex 1 with minWidth 0 so long copy wraps inside the column rather
    // than pushing the check slot off the row.
    bucketText: {
      flex: 1,
      minWidth: 0,
    },
    checkSlot: {
      width: 24,
      height: 24,
      alignItems: 'center',
      justifyContent: 'center',
    },
    bucketTitle: {
      fontSize: 16,
      lineHeight: 19,
      fontWeight: '600',
      color: c.ink,
    },
    // 13 on a 17 line, 3 under the title: was 12 on 19 with no gap, which
    // read cramped against the title and spread loosely once it wrapped.
    bucketDescription: {
      marginTop: 3,
      fontSize: 13,
      lineHeight: 17,
      color: c.inkSecondary,
    },
    // Figma "Continue Button States": 362 x 45.
    continueButton: {
      height: 45,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    continueButtonEnabled: {
      backgroundColor: c.brand,
      borderColor: c.brand,
    },
    continueText: {
      fontSize: 16,
      fontWeight: '600',
      color: c.ink,
    },
    continueTextEnabled: {
      color: '#FFFFFF',
    },
  });
