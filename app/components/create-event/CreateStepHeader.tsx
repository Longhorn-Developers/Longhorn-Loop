// The top of every create-wizard step (LOOP-397): the "Create an Event" row,
// the five-segment progress bar, the "STEP N OF 5" eyebrow and the step title.
//
// Each step used to carry its own copy of this -- six near-identical header
// blocks and six copies of the same style sheet -- which is how the step count
// came to be hand-typed ("STEP 4 OF 6") in six places. The number now comes
// from CREATE_EVENT_STEPS, so adding or removing a step cannot leave a screen
// claiming the wrong total.
//
// EVERY NUMBER BELOW IS LIFTED FROM THE FIGMA (section 7, "Create event --
// refreshed", 402 x 874 frames). The section draws two header layouts, and
// both are reproduced rather than averaged:
//
//   'kept'      steps 1-3. Header row 29 tall, then 26 to the bar, 18 to a
//               19pt-box eyebrow, 8 to a 19pt-box title. The subtitle (when
//               the step has one in the same block) sits 24 below.
//   'refreshed' step 4 onward. Header row, then 24 to the bar, 12 to a 14pt
//               eyebrow, 4 to a 23pt title, 4 to a 16pt subtitle.
//   'review'    "6 Review & post" (LOOP-399): 'refreshed' with no bar. The
//               eyebrow ("ALMOST DONE") sits 24 under the header row, where
//               the bar would start -- Review is not a numbered step.
//
// Font sizes are inferred from those boxes (Figma box height ~= line height)
// and matched to the existing wizard where that was ambiguous: the eyebrow stays
// the 12pt it always was. The one deliberate departure is "Create an Event": it is
// TYPE.pageTitle (32pt), like Explore and Organizations, so every tab opens with
// the same size title. Its row is 38 tall for that, where the Figma's is 29.

import * as haptics from '@/app/lib/haptics';
import { useCreateEvent, CREATE_EVENT_STEPS } from '@/app/context/CreateEventContext';
import StepIndicator from '@/app/components/create-event/StepIndicator';
import { useThemeColors } from '@/app/lib/themeColors';
import { PAGE_HEADER, TYPE } from '@/app/lib/typography';
import IconButton from '@/app/components/buttons/IconButton';
import ArrowIcon from '@/assets/images/arrow-back.svg';
import CancelCreateButton from '@/app/components/create-event/CancelCreateButton';
import React from 'react';
import { Platform, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/** Figma "maki:arrow": a 15 x 15 slot in a 29pt-tall row, the title 29pt from its left edge. */
const ARROW_SIZE = 15;
/**
 * The glyph drawn inside that slot. maki draws its arrow inset in the 15pt
 * frame (about 11pt of ink, centred), but our exported SVG is the bare path
 * stretched to the full 15. At 15 the arrow ran right up to the title -- the
 * 14pt gap was measured from the slot, and the ink filled the slot. Drawn at
 * the Figma ink size and centred, the gap to "Create an Event" reads as it
 * does in the frame.
 */
const ARROW_GLYPH = 11;

/** Top padding every step's scroll view already has. */
const STEP_PAD_TOP = 8;

export type CreateStepHeaderVariant = 'kept' | 'refreshed' | 'review';

/**
 * The "<- Create an Event" row. Figma "Frame 483": 362 x 29, the arrow at the
 * left and the title starting at x=29.
 *
 * The arrow's exported coordinates read (15, 22) -- that is maki:arrow rotated
 * 180 degrees about its own origin, so its real box is x 0-15, y 7-22: flush
 * left and vertically centred in the 29pt row. The asset points right, so it
 * is rotated here the same way.
 *
 * Step 1 has nothing behind it, so it draws no arrow and the title starts at the
 * left edge, in line with "STEP 1 OF 5" below and with the titles on Explore and
 * Orgs. An empty arrow slot there read as a mistake. From step 2 the title sits
 * at x=29, after the arrow.
 */
function HeaderRow({ onBack, busy }: { onBack: (() => void) | null; busy: boolean }) {
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  // Puts the title at the height it has on Explore and Orgs. The steps use React
  // Native's own SafeAreaView, which only clears the status bar on iOS.
  const marginTop =
    PAGE_HEADER.titleTop - STEP_PAD_TOP + (Platform.OS === 'android' ? insets.top : 0);
  return (
    <View className="h-[38px] flex-row items-center" style={{ marginTop }}>
      {onBack ? (
        // A 44 box (app/lib/sizing.ts) instead of a slop-padded 15pt slot:
        // Android drops the part of a hitSlop outside the row. The negative
        // margins give back exactly the 15 x 38 the slot measures, so "Create an
        // Event" stays at x=29.
        <IconButton
          accessibilityLabel="Go back"
          onPress={() => {
            haptics.tap();
            onBack();
          }}
          align="start"
          className="-my-[3px] -mr-[29px]"
        >
          <View
            style={{ width: ARROW_SIZE, height: ARROW_SIZE }}
            className="items-center justify-center"
          >
            <ArrowIcon
              width={ARROW_GLYPH}
              height={ARROW_GLYPH}
              color={colors.ink}
              style={{ transform: [{ rotate: '180deg' }] }}
            />
          </View>
        </IconButton>
      ) : null}
      <Text
        accessibilityRole="header"
        // Shrinks rather than running into Cancel on a narrow phone or with
        // larger text switched on.
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.6}
        style={TYPE.pageTitle}
        // 14 = 29 (title x) - 15 (arrow width).
        className={`shrink text-lhlInk ${onBack ? 'ml-[14px]' : ''}`}
      >
        Create an Event
      </Text>
      {/* On every step, so leaving never means tapping Back to the start. */}
      <CancelCreateButton disabled={busy} />
    </View>
  );
}

export interface CreateStepHeaderProps {
  title: string;
  /**
   * The line under the title. Steps 1-2 draw it 24pt below a 'kept' title;
   * step 4 draws it 4pt below a 'refreshed' one. Step 3 omits it here because
   * its subtitle shares a row with the tag counter, further down the screen.
   */
  subtitle?: React.ReactNode;
  variant?: CreateStepHeaderVariant;
  /** 'review' only: the eyebrow in place of "STEP N OF 5". */
  eyebrow?: string;
  /** The event is being posted: too late to cancel. */
  busy?: boolean;
}

export default function CreateStepHeader({
  title,
  subtitle,
  variant = 'kept',
  eyebrow: eyebrowOverride,
  busy = false,
}: CreateStepHeaderProps) {
  const { stepIndex, goBack } = useCreateEvent();
  const eyebrow = eyebrowOverride ?? `STEP ${stepIndex + 1} OF ${CREATE_EVENT_STEPS.length}`;

  if (variant === 'refreshed' || variant === 'review') {
    const review = variant === 'review';
    return (
      <View>
        <HeaderRow onBack={stepIndex > 0 ? goBack : null} busy={busy} />
        {/* Title block at y=123, 24 under the 29pt row that starts at y=70. */}
        {review ? null : <StepIndicator style={{ marginTop: 24 }} />}
        {/* "t" at y=17 under a 5pt bar: 12. Eyebrow 14 / title 23 / subtitle
            16, each 4 apart (18 - 14, 45 - 41). Review's block has no bar, so
            its eyebrow is the block's top, 24 under the header row. */}
        <Text
          className={`${review ? 'mt-[24px]' : 'mt-[12px]'} font-roboto-semibold text-[12px] leading-[14px] tracking-[1px] text-lhlSecondaryTextGrey`}
        >
          {eyebrow}
        </Text>
        <Text
          accessibilityRole="header"
          className="mt-[4px] font-roboto-semibold text-[20px] leading-[23px] text-lhlInk"
        >
          {title}
        </Text>
        {/* Short burnt-orange accent under the title, as under Home's section
            headers (components/home/SectionHeader.tsx): 36 wide at 75%. 2pt, not
            the 1pt hairline asked for -- 1pt all but vanished on a phone. */}
        <View
          accessible={false}
          importantForAccessibility="no"
          className="mt-[8px] h-[2px] w-[36px] rounded-full bg-lhlBurntOrange opacity-75"
        />
        {subtitle ? (
          <Text className="mt-[8px] font-roboto text-[14px] leading-[16px] text-lhlSecondaryTextGrey">
            {subtitle}
          </Text>
        ) : null}
      </View>
    );
  }

  return (
    <View>
      <HeaderRow onBack={stepIndex > 0 ? goBack : null} busy={busy} />
      {/* Frame 574 at y=125: 26 under the header row. */}
      <StepIndicator style={{ marginTop: 26 }} />
      {/* Frame 570 at y=23 under a 5pt bar: 18. */}
      <Text className="mt-[18px] font-roboto-semibold text-[12px] leading-[19px] tracking-[1px] text-lhlSecondaryTextGrey">
        {eyebrow}
      </Text>
      {/*
        The title's Figma box is 19pt tall, but the text in it is the wizard's
        24pt step title -- Frame 570 hugs "Who's Posting?" at 172pt wide, which
        is 24pt Roboto, not 16. Figma lets the glyphs overflow a fixed 19pt line
        box; RN would clip them on Android. So the Text gets an honest 28pt line
        and the 4.5pt it grows by on each side comes back out of the margins
        (8 - 4.5 above, -4.5 below): the glyphs land where the design has them
        and everything underneath stays on the Figma's y.
      */}
      <Text
        accessibilityRole="header"
        className="-mb-[4.5px] mt-[3.5px] font-roboto-medium text-[24px] leading-[28px] text-lhlInk"
      >
        {title}
      </Text>
      {subtitle ? (
        // Frame 419 at y=93, 24 under the title block; 14pt type on a 16pt line
        // (its two-line box is 32 tall).
        <Text className="mt-[24px] font-roboto text-[14px] leading-[16px] text-lhlInk">
          {subtitle}
        </Text>
      ) : null}
    </View>
  );
}
