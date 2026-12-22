import * as haptics from '@/app/lib/haptics';
import CreateStepHeader from '@/app/components/create-event/CreateStepHeader';
import { FieldError, RequiredMark } from '@/app/components/create-event/RequiredField';
import ChipCloseIcon from '@/assets/images/chip-close.svg';
import ChipPlusIcon from '@/assets/images/chip-plus.svg';
import { MAX_INTEREST_TAGS, useCreateEvent } from '@/app/context/CreateEventContext';
import { INTEREST_CATEGORIES } from '@/app/lib/interestCategories';
import type { ThemeColors } from '@/app/lib/themeColors';
import { useThemeColors } from '@/app/lib/themeColors';
import { useBucketColors } from '@/app/lib/bucketColors';
import { type Elevation, useElevation } from '@/app/lib/elevation';
import { CONTROL_HEIGHT, CONTROL_LABEL, MIN_TAP_TARGET, hitSlopFor } from '@/app/lib/sizing';
import React, { useState, useMemo } from 'react';
import {
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';

/**
 * Figma "Change": a 74 x 25 target at the right of the bucket card. Drawn at
 * the 44 floor instead (app/lib/sizing.ts) -- the card is 65 tall, so the
 * taller box fits inside it and nothing moves.
 */
const CHANGE_HEIGHT = MIN_TAP_TARGET;

export default function InterestTags() {
  const elevation = useElevation();
  const colors = useThemeColors();
  const bucketColors = useBucketColors();
  const styles = useMemo(() => makeStyles(colors, elevation), [colors, elevation]);
  const { data, update, goNext, goToStep } = useCreateEvent();

  // Tags come from the category matching the discovery bucket picked in
  // step 2. That step is required, so this will always resolve.
  const bucket = useMemo(
    () => INTEREST_CATEGORIES.find((c) => c.id === data.discoveryBucket) ?? null,
    [data.discoveryBucket],
  );
  const tags = bucket?.tags ?? [];

  const canContinue = data.interestTags.length > 0;
  const atLimit = data.interestTags.length >= MAX_INTEREST_TAGS;

  const toggleTag = (tag: string) => {
    const isSelected = data.interestTags.includes(tag);
    if (isSelected) {
      update({ interestTags: data.interestTags.filter((t) => t !== tag) });
      return;
    }
    if (atLimit) return;
    update({ interestTags: [...data.interestTags, tag] });
  };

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

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <CreateStepHeader title="Add Up to 5 Interest Tags" />

        {/* The bucket these tags come from, with a way back to change it
            (LOOP-397, Figma "Frame 579"). Tags are derived from the bucket, so
            seeing which one you are picking from -- and that changing it is one
            tap away -- answers "why are these the only tags?" before it is
            asked. Change jumps back rather than editing in place, because
            step 2 is where the bucket choice (and its clearing of these tags)
            lives. */}
        {bucket ? (
          <View style={styles.bucketCard}>
            {/* Same tile colour the bucket had on step 2, so the choice carries
                over visually (app/lib/bucketColors.ts). */}
            <View style={[styles.bucketAvatar, { backgroundColor: bucketColors(bucket.id).tile }]}>
              <bucket.icon width={22} height={22} color={bucketColors(bucket.id).icon} />
            </View>
            <View style={styles.bucketText}>
              <Text style={styles.bucketTitle} numberOfLines={1}>
                {bucket.label}
              </Text>
              <Text style={styles.bucketDescription} numberOfLines={1}>
                {bucket.description}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Change discovery bucket, currently ${bucket.label}`}
              onPress={() => {
                haptics.tap();
                goToStep(1);
              }}
              style={styles.changeButton}
            >
              <Text style={styles.changeText}>Change</Text>
            </Pressable>
          </View>
        ) : null}

        <View style={styles.instructionRow}>
          <Text style={styles.instruction}>
            Pick interests so the right people find your event.
            <RequiredMark />
          </Text>
          <View style={styles.counterPill}>
            <Text style={styles.counterText}>
              {data.interestTags.length}/{MAX_INTEREST_TAGS}
            </Text>
          </View>
        </View>

        <FieldError
          show={attempted && !canContinue}
          message="Pick at least one tag so people can find your event."
        />

        <View style={styles.chipWrap}>
          {tags.map((tag) => {
            const isSelected = data.interestTags.includes(tag);
            const disabled = !isSelected && atLimit;
            return (
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected, disabled }}
                key={tag}
                onPress={() => {
                  haptics.select();
                  toggleTag(tag);
                }}
                activeOpacity={disabled ? 1 : 0.85}
                disabled={disabled}
                hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
                style={[
                  styles.chip,
                  isSelected && styles.chipSelected,
                  disabled && styles.chipDisabled,
                ]}
              >
                {isSelected ? (
                  <ChipCloseIcon width={7} height={7} color="#FFFFFF" />
                ) : (
                  <ChipPlusIcon width={8} height={8} color={colors.ink} />
                )}
                <Text style={[styles.chipText, isSelected && styles.chipTextSelected]}>{tag}</Text>
              </TouchableOpacity>
            );
          })}
        </View>

        <TouchableOpacity
          accessibilityRole="button"
          onPress={() => {
            haptics.tap();
            onContinue();
          }}
          activeOpacity={0.85}
          // NOT disabled: a disabled button cannot explain itself.
          accessibilityState={{ disabled: !canContinue }}
          style={[styles.continueButton, canContinue && styles.continueButtonEnabled]}
        >
          <Text style={[styles.continueText, canContinue && styles.continueTextEnabled]}>
            Continue
          </Text>
        </TouchableOpacity>
      </ScrollView>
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
      paddingHorizontal: 20,
      paddingTop: 8,
      paddingBottom: 40,
    },
    // LOOP-397, Figma "Create · 3 Interest tags". Bucket card 18 under the
    // title block (y=87 against 69), same 65pt row as step 2.
    bucketCard: {
      marginTop: 18,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 20,
      minHeight: 65,
      paddingLeft: 15,
      paddingRight: 10,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
      ...elevation.card,
    },
    bucketAvatar: {
      width: 38,
      height: 36,
      borderRadius: 10,
      backgroundColor: c.surfaceMuted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    bucketText: {
      flex: 1,
    },
    bucketTitle: {
      fontSize: 16,
      lineHeight: 19,
      fontWeight: '600',
      color: c.ink,
    },
    bucketDescription: {
      fontSize: 12,
      lineHeight: 19,
      color: c.ink,
    },
    changeButton: {
      width: 74,
      height: CHANGE_HEIGHT,
      alignItems: 'center',
      justifyContent: 'center',
    },
    changeText: {
      fontSize: 14,
      fontWeight: '600',
      color: c.accent,
    },
    // Frame 578: 18 under the bucket card, 32 tall, the copy and the 36 x 28
    // counter 16 apart (310 + 16 = 326).
    instructionRow: {
      marginTop: 18,
      minHeight: 32,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 16,
    },
    instruction: {
      flex: 1,
      fontSize: 14,
      color: c.ink,
      lineHeight: 16,
    },
    counterPill: {
      minWidth: 36,
      height: 28,
      paddingHorizontal: 9,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 20,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    counterText: {
      fontSize: 12,
      lineHeight: 14,
      fontWeight: '500',
      color: c.ink,
    },
    // Group 42: 7 under the copy row (y=209 against 202), chips 28 tall, rows
    // 34 apart (so 6 between) and 5 between chips in a row. Continue is 46
    // under the last row (418 against 372).
    chipWrap: {
      marginTop: 7,
      flexDirection: 'row',
      flexWrap: 'wrap',
      // 8, not the frame's 5/6: the chips carry a 4pt hitSlop each side, and
      // a tighter gap lets one chip's slop swallow its neighbour's taps.
      columnGap: 8,
      rowGap: 8,
      marginBottom: 46,
    },
    // Figma drew 28 tall with 12px labels; grown to the compact chip size
    // (app/lib/sizing.ts) so every tappable chip in the app is the same.
    chip: {
      height: CONTROL_HEIGHT.compact,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 14,
      borderRadius: 20,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    chipSelected: {
      borderColor: c.brand,
      backgroundColor: c.brand,
    },
    chipDisabled: {
      opacity: 0.4,
    },
    chipText: {
      fontSize: CONTROL_LABEL.control,
      lineHeight: 18,
      fontWeight: '500',
      color: c.ink,
    },
    chipTextSelected: {
      color: '#FFFFFF',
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
