// Step 4 of the create flow: "Event details" (LOOP-397).
//
// Rebuilt to the refreshed Figma (section 7, "Create · 4 Event details"):
// title, description, Where (In person / Online plus the location), event
// type, and a collapsible "More options" holding the flyer, the RSVP link and
// perks -- the fields that used to fill a whole sixth "Optional Extras" step.
// The subtitle says it: "Just the essentials." Everything an officer must
// answer is above the fold; everything they may answer is one tap down, on
// the same screen, instead of a step they had to walk through either way.
//
// What is NOT here any more: date and time. Timing is the last step (index 4,
// `whenIsIt`), which LOOP-398 rebuilds with single / weekly-series modes.
// Capacity and the org points category moved there with Post for now, since
// the Figma's step 4 has no place for them and they are only meaningful next
// to the post action anyway.
//
// Every dimension below is from the frame, and the comments cite the node.
// Colours map onto the existing lhl* tokens; the Figma's own swatches are not
// used directly so dark mode keeps working.

import * as haptics from '@/app/lib/haptics';
import Chip from '@/app/components/create-event/Chip';
import CreateStepHeader from '@/app/components/create-event/CreateStepHeader';
import { FieldError, RequiredMark } from '@/app/components/create-event/RequiredField';
import SaveDraftButton from '@/app/components/create-event/SaveDraftButton';
import UrlInputHint from '@/app/components/create-event/UrlInputHint';
import { useCreateEvent } from '@/app/context/CreateEventContext';
import { useThemeColors } from '@/app/lib/themeColors';
import { hitSlopFor } from '@/app/lib/tapTarget';
import ChevronRightIcon from '@/assets/images/chevron-right.svg';
import {
  LinkSimpleIcon,
  MapPinIcon,
  SlidersHorizontalIcon,
  TagIcon,
  TextAlignLeftIcon,
  TextTIcon,
  type IconProps,
} from 'phosphor-react-native';
import GiftIcon from '@/assets/images/gift.svg';
import ImagePlusIcon from '@/assets/images/image-plus.svg';
import LinkIcon from '@/assets/images/link.svg';
import { EVENT_BENEFIT_OPTIONS } from '@/shared/eventBenefits';
// The picker's options live in shared/ since LOOP-274, because the Worker
// validates and stores the answer and the two lists must not drift. The eight
// Figma chips are exactly those eight ids, in the same order.
import { EVENT_TYPES } from '@/shared/eventTypes';
import { checkExternalUrlInput } from '@/shared/externalUrl';
import { LOCATION_PLACEHOLDER, VENUE_TYPE_LABELS, VENUE_TYPES } from '@/shared/venueType';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import React, { useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  Text,
  TextInput,
  View,
  type TextStyle,
} from 'react-native';
import type { SvgProps } from 'react-native-svg';

const TITLE_MAX = 80;
const DESCRIPTION_MAX = 500;

/**
 * A single-line TextInput centres its own text when it is given a height, but
 * on Android the font's ascent padding stacks on any vertical padding and the
 * text sits high. Fixed 45pt height (Figma "Input"), no vertical padding,
 * font padding off: the input does the centring.
 */
const SINGLE_LINE: TextStyle = {
  paddingVertical: 0,
  includeFontPadding: false,
  textAlignVertical: 'center',
};

/**
 * The icon column, Google Calendar's event editor style: every section gets a
 * glyph in a fixed column at the left, and its label and control line up in
 * one column to the right, so the form scans as a list of kinds of thing
 * (what, about, where, which, extras) rather than a stack of boxes.
 *
 * 20pt glyph on the label's 19pt line, 12 before the content. Regular weight
 * in inkSecondary, like GCal's grey outline icons: present, not competing
 * with the labels.
 */
const ICON_SIZE = 20;
const ICON_GAP = 12;

function IconRow({
  Icon,
  className = 'mt-[24px]',
  children,
}: {
  Icon: React.ComponentType<IconProps>;
  className?: string;
  children: React.ReactNode;
}) {
  const colors = useThemeColors();
  return (
    <View className={`flex-row ${className}`} style={{ gap: ICON_GAP }}>
      <View accessible={false} importantForAccessibility="no-hide-descendants">
        <Icon size={ICON_SIZE} color={colors.inkSecondary} />
      </View>
      <View className="flex-1">{children}</View>
    </View>
  );
}

/**
 * How a text field is drawn: filled, not outlined. A soft warm-grey fill on
 * 12pt corners and no visible border at rest -- the outlined boxes read as a
 * stack of form controls, where a fill sits quietly under the icon column.
 * A border shows only when it means something: brand while the field has
 * focus, red when it is invalid. The 1pt border is always there (transparent
 * at rest) so focusing never shifts the layout by a point.
 *
 * `onCard`: inside a More options card, which has the grey fill itself, so
 * the field takes the surface colour to stand out from it.
 */
function fieldClass({
  focused,
  invalid = false,
  onCard = false,
}: {
  focused: boolean;
  invalid?: boolean;
  onCard?: boolean;
}): string {
  const fill = onCard ? 'bg-lhlSurface' : 'bg-lhlSurfaceGrey';
  const edge = invalid
    ? 'border-lhlDestructiveRed'
    : focused
      ? 'border-lhlBurntOrange'
      : 'border-transparent';
  return `rounded-xl border ${fill} ${edge}`;
}

/** A field: 16pt label on a 19pt line, its control 8 below (Input at y=27). */
function Field({
  Icon,
  label,
  required = false,
  children,
}: {
  Icon: React.ComponentType<IconProps>;
  label: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    // Fields are 24 apart: Field at y=225, the next at 321 after 72 of field.
    <IconRow Icon={Icon}>
      <Text className="mb-[8px] font-roboto-semibold text-[16px] leading-[19px] text-lhlInk">
        {label}
        {required ? <RequiredMark /> : null}
      </Text>
      {children}
    </IconRow>
  );
}

/**
 * A "More options" row. Figma "Row": 62 tall; a 36pt icon tile 17 from the
 * left with an 18pt glyph centred in it; the copy 12 right of the tile
 * (x=65) as a 19pt title over a 14pt hint, 2 apart; the 18 x 19 chevron 17
 * from the right.
 *
 * The chevron points right in the drawing, which on a phone reads as "opens a
 * screen". These open in place instead -- a whole screen for one URL field
 * would be the extra step this design just removed -- so the chevron turns
 * down while its editor is showing, which is the standard disclosure cue.
 */
function OptionRow({
  Icon,
  title,
  hint,
  open,
  onToggle,
  children,
}: {
  Icon: React.FC<SvgProps>;
  title: string;
  hint: string;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const colors = useThemeColors();
  return (
    // Filled card, no outline, matching the fields above (see fieldClass).
    <View className="overflow-hidden rounded-xl bg-lhlSurfaceGrey">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${title}. ${hint}`}
        onPress={() => {
          haptics.tap();
          onToggle();
        }}
        className="h-[60px] flex-row items-center px-[16px]"
        // 60 tall; the Figma's 62 counted a 1pt outline the card no longer has.
      >
        <View className="h-[36px] w-[36px] items-center justify-center rounded-[10px] bg-lhlSurface">
          <Icon width={18} height={18} color={colors.ink} />
        </View>
        <View className="ml-[12px] flex-1">
          <Text
            numberOfLines={1}
            className="font-roboto-medium text-[16px] leading-[19px] text-lhlInk"
          >
            {title}
          </Text>
          <Text
            numberOfLines={1}
            className="mt-[2px] font-roboto text-[12px] leading-[14px] text-lhlSecondaryTextGrey"
          >
            {hint}
          </Text>
        </View>
        <View className="ml-[12px]" style={{ transform: [{ rotate: open ? '90deg' : '0deg' }] }}>
          <ChevronRightIcon width={18} height={19} color={colors.inkMuted} />
        </View>
      </Pressable>
      {open ? <View className="px-[16px] pb-[16px]">{children}</View> : null}
    </View>
  );
}

export default function EventDetails() {
  const colors = useThemeColors();
  const { data, update, goNext } = useCreateEvent();

  const missingTitle = data.title.trim().length === 0;
  const missingDescription = data.description.trim().length === 0;
  const missingType = data.eventType === null;
  const rsvpInvalid = checkExternalUrlInput(data.rsvpUrl).kind === 'invalid';
  const canContinue = !missingTitle && !missingDescription && !missingType && !rsvpInvalid;

  /**
   * Set by a Continue press, never by typing.
   *
   * The step opens with three empty required fields, and marking them red on
   * arrival would be scolding someone for not having started. Pressing
   * Continue is the moment they claim to be finished, and that is when naming
   * what is missing is help rather than nagging.
   */
  const [attempted, setAttempted] = useState(false);

  /**
   * "More options" starts open because the Figma draws it open: three rows,
   * each one line, is cheap, and a closed header alone hides that a flyer can
   * go on the event at all. The rows inside start closed. A row whose field
   * already has something in it (coming back to this step) opens on mount so
   * the answer is visible rather than summarised.
   */
  const [moreOpen, setMoreOpen] = useState(true);
  // Which text field has focus, for its brand border (see fieldClass).
  const [focused, setFocused] = useState<'title' | 'description' | 'location' | 'rsvp' | null>(
    null,
  );
  const focusProps = (key: NonNullable<typeof focused>) => ({
    onFocus: () => setFocused(key),
    onBlur: () => setFocused((current) => (current === key ? null : current)),
  });
  const [flyerOpen, setFlyerOpen] = useState(data.imageUrl !== null);
  const [rsvpOpen, setRsvpOpen] = useState(data.rsvpUrl.trim().length > 0);
  const [perksOpen, setPerksOpen] = useState(data.benefits.length > 0);

  const onContinue = () => {
    if (!canContinue) {
      setAttempted(true);
      // A bad RSVP link is the one blocker that can be out of sight -- inside
      // a collapsed row -- so it is opened to show its own error underneath.
      if (rsvpInvalid) {
        setMoreOpen(true);
        setRsvpOpen(true);
      }
      return;
    }
    goNext();
  };

  const onUpload = async () => {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert(
        'Photo access needed',
        'Enable photo library access in Settings to upload a flyer.',
      );
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsEditing: true,
      aspect: [16, 9],
      quality: 0.85,
    });

    if (result.canceled) return;
    const asset = result.assets[0];
    if (asset?.uri) {
      update({
        imageUrl: asset.uri,
        imageName: asset.fileName ?? null,
        imageMimeType: asset.mimeType ?? null,
      });
    }
  };

  const isOnline = data.venueType === 'online';

  return (
    // style, not className: this is React Native's SafeAreaView, which
    // NativeWind does not map (it only maps react-native-safe-area-context's).
    // As className="flex-1 ..." the flex was dropped, the screen collapsed to
    // zero height, and the step showed as a blank background. Steps 1-3 pass a
    // style for the same reason.
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          // 20pt gutters (Content children at x=20 of a 402 frame). The bottom
          // 24 is the Figma's gap from the button to the nav spacer; the tab
          // bar's own clearance is added by the create tab (LOOP-328).
          contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24 }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <CreateStepHeader
            variant="refreshed"
            title="Event details"
            subtitle="Just the essentials. You can add more after posting."
          />

          <Field Icon={TextTIcon} label="Event title" required>
            <TextInput
              accessibilityLabel="Event title"
              value={data.title}
              onChangeText={(text) => update({ title: text })}
              placeholder="Weekly Build Night"
              placeholderTextColor={colors.inkMuted}
              maxLength={TITLE_MAX}
              returnKeyType="next"
              // Input: 45 tall, text 13 in from the left.
              {...focusProps('title')}
              className={`h-[45px] px-[13px] font-roboto text-[16px] text-lhlInk ${fieldClass({
                focused: focused === 'title',
                invalid: attempted && missingTitle,
              })}`}
              style={SINGLE_LINE}
            />
            <FieldError show={attempted && missingTitle} message="Add a title for your event." />
          </Field>

          <Field Icon={TextAlignLeftIcon} label="Description" required>
            <TextInput
              accessibilityLabel="Event description"
              value={data.description}
              onChangeText={(text) => update({ description: text })}
              placeholder="What should people expect? Who is it for?"
              placeholderTextColor={colors.inkMuted}
              maxLength={DESCRIPTION_MAX}
              multiline
              textAlignVertical="top"
              // Input: 83 tall, the text 13 in on every side, 16pt on 19.
              {...focusProps('description')}
              className={`min-h-[83px] p-[13px] font-roboto text-[16px] leading-[19px] text-lhlInk ${fieldClass(
                { focused: focused === 'description', invalid: attempted && missingDescription },
              )}`}
            />
            <FieldError
              show={attempted && missingDescription}
              message="Tell people what your event is about."
            />
          </Field>

          {/*
            Where. Venue type became a hard server requirement in LOOP-260 and
            used to live on the Extras step; the refreshed design puts it here,
            directly above the location, because it changes what the location
            means -- the placeholder (and the icon) follow the choice, so a Zoom
            host is not asked for a room number.

            Single-select and always one of the two: the column is NOT NULL and
            "neither" is not a state an event can be in. Pre-answered with the
            common case, which is why it carries no asterisk.
          */}
          <Field Icon={isOnline ? LinkSimpleIcon : MapPinIcon} label="Where">
            {/* Chips: 26 tall, 8 apart (Online at x=92 after an 84pt chip). */}
            <View accessibilityRole="radiogroup" className="flex-row gap-[8px]">
              {VENUE_TYPES.map((option) => (
                <Chip
                  key={option}
                  role="radio"
                  label={VENUE_TYPE_LABELS[option]}
                  selected={data.venueType === option}
                  onPress={() => update({ venueType: option })}
                />
              ))}
            </View>
            {/* Input 8 under the chips. No pin inside the box any more: the
                section's own icon (pin, or link when Online) now says it. */}
            <View
              className={`mt-[8px] h-[45px] flex-row items-center pl-[13px] ${fieldClass({
                focused: focused === 'location',
              })}`}
            >
              <TextInput
                {...focusProps('location')}
                accessibilityLabel={isOnline ? 'Meeting link' : 'Location'}
                value={data.locationFull}
                onChangeText={(text) => update({ locationFull: text })}
                placeholder={LOCATION_PLACEHOLDER[data.venueType]}
                placeholderTextColor={colors.inkMuted}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType={isOnline ? 'url' : 'default'}
                className="h-full flex-1 pr-[13px] font-roboto text-[16px] text-lhlInk"
                style={SINGLE_LINE}
              />
            </View>
          </Field>

          <Field Icon={TagIcon} label="Event type" required>
            {/* Chips wrap 8 apart both ways (rows at y=0, 34, 68). */}
            <View accessibilityRole="radiogroup" className="flex-row flex-wrap gap-[8px]">
              {EVENT_TYPES.map((type) => (
                <Chip
                  key={type.id}
                  role="radio"
                  label={type.label}
                  selected={type.id === data.eventType}
                  onPress={() => update({ eventType: type.id })}
                />
              ))}
            </View>
            <FieldError show={attempted && missingType} message="Pick an event type." />
          </Field>

          {/* More options: 24 under Event type (y=730 against 706); rows 12
              under the label (y=31) and 12 apart (105 - 93). In the icon
              column like the fields above. */}
          <IconRow Icon={SlidersHorizontalIcon}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: moreOpen }}
              onPress={() => {
                haptics.tap();
                setMoreOpen((open) => !open);
              }}
              hitSlop={hitSlopFor(19, 362)}
              className="flex-row items-center justify-between"
            >
              <Text className="font-roboto-semibold text-[16px] leading-[19px] text-lhlInk">
                More options
              </Text>
              <View style={{ transform: [{ rotate: moreOpen ? '-90deg' : '90deg' }] }}>
                <ChevronRightIcon width={18} height={19} color={colors.inkMuted} />
              </View>
            </Pressable>

            {moreOpen ? (
              <View className="mt-[12px] gap-[12px]">
                <OptionRow
                  Icon={ImagePlusIcon}
                  title="Flyer or cover image"
                  hint={data.imageUrl ? 'Photo added' : 'Add a photo so your event stands out'}
                  open={flyerOpen}
                  onToggle={() => setFlyerOpen((open) => !open)}
                >
                  {/* The tile re-opens the picker, which swaps the flyer but
                      can never get back to none. The X is the only way out, so
                      it sits over the image -- a control that only exists once
                      there is something to remove. */}
                  <View>
                    <Pressable
                      onPress={() => {
                        haptics.tap();
                        onUpload();
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={
                        data.imageUrl ? 'Change flyer image' : 'Upload flyer image'
                      }
                      // On the card's grey: a surface-coloured drop zone, its
                      // dashed edge kept (it is what says "drop / tap to add")
                      // but in the soft border colour, not the hard one.
                      className={`h-[160px] items-center justify-center overflow-hidden rounded-xl ${
                        data.imageUrl
                          ? 'bg-lhlSurface'
                          : 'border border-dashed border-lhlBorderSoft bg-lhlSurface'
                      }`}
                    >
                      {data.imageUrl ? (
                        <Image
                          accessible={false}
                          importantForAccessibility="no"
                          source={{ uri: data.imageUrl }}
                          style={{ width: '100%', height: '100%' }}
                          contentFit="cover"
                        />
                      ) : (
                        <View className="items-center gap-[8px]">
                          <ImagePlusIcon width={22} height={22} color={colors.ink} />
                          <Text className="font-roboto text-[14px] text-lhlInk">Tap to Upload</Text>
                        </View>
                      )}
                    </Pressable>
                    {data.imageUrl ? (
                      // Scrim disc, not a themed surface: it sits on whatever
                      // photo was picked, and a light chip vanishes on a pale
                      // flyer.
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Remove flyer image"
                        hitSlop={hitSlopFor(28, 28)}
                        onPress={() => {
                          haptics.tap();
                          update({ imageUrl: null, imageName: null, imageMimeType: null });
                        }}
                        className="absolute right-[8px] top-[8px] h-[28px] w-[28px] items-center justify-center rounded-full bg-lhlScrim/55 active:bg-lhlScrim/80"
                      >
                        <Text className="font-roboto-semibold text-[15px] leading-[17px] text-white">
                          ✕
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                </OptionRow>

                <OptionRow
                  Icon={LinkIcon}
                  title="RSVP link"
                  hint={data.rsvpUrl.trim() || 'Optional external link'}
                  open={rsvpOpen}
                  onToggle={() => setRsvpOpen((open) => !open)}
                >
                  <TextInput
                    accessibilityLabel="RSVP link"
                    value={data.rsvpUrl}
                    onChangeText={(text) => update({ rsvpUrl: text })}
                    placeholder="tickets.example.com/your-event"
                    placeholderTextColor={colors.inkMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="url"
                    {...focusProps('rsvp')}
                    className={`h-[45px] px-[13px] font-roboto text-[16px] text-lhlInk ${fieldClass(
                      {
                        focused: focused === 'rsvp',
                        invalid: attempted && rsvpInvalid,
                        onCard: true,
                      },
                    )}`}
                    style={SINGLE_LINE}
                  />
                  <UrlInputHint value={data.rsvpUrl} />
                </OptionRow>

                {/* Perks. Multi-select, because an event can offer more than
                    one and the filter is an OR over the set. Options come from
                    shared/eventBenefits.ts, which the HornsLink scrape also
                    writes, so a user event and a scraped one answer the same
                    `?benefit=` query (LOOP-259). */}
                <OptionRow
                  Icon={GiftIcon}
                  title="Perks"
                  hint={
                    data.benefits.length > 0 ? data.benefits.join(', ') : 'Free food, swag, prizes'
                  }
                  open={perksOpen}
                  onToggle={() => setPerksOpen((open) => !open)}
                >
                  <View className="flex-row flex-wrap gap-[8px]">
                    {EVENT_BENEFIT_OPTIONS.map((perk) => {
                      const selected = data.benefits.includes(perk);
                      return (
                        <Chip
                          key={perk}
                          role="checkbox"
                          label={perk}
                          selected={selected}
                          onPress={() =>
                            update({
                              benefits: selected
                                ? data.benefits.filter((b) => b !== perk)
                                : [...data.benefits, perk],
                            })
                          }
                        />
                      );
                    })}
                  </View>
                </OptionRow>
              </View>
            ) : null}
          </IconRow>

          {/* Button: 24 under More options (y=995 against 971), 45 tall.
              NOT disabled -- a disabled button cannot say which of the three
              required fields it is waiting for. */}
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: !canContinue }}
            onPress={() => {
              haptics.tap();
              onContinue();
            }}
            className={`mt-[24px] h-[45px] items-center justify-center rounded-xl border active:opacity-80 ${
              canContinue
                ? 'border-lhlBurntOrange bg-lhlBurntOrange'
                : 'border-transparent bg-lhlSurfaceGrey'
            }`}
          >
            <Text
              className={`font-roboto-semibold text-[16px] ${
                canContinue ? 'text-white' : 'text-lhlInk'
              }`}
            >
              Continue
            </Text>
          </Pressable>
          {/* Drafts need only a title (LOOP-360), and this is now the step an
              officer most often stalls on -- a room not booked yet, a flyer
              not designed -- so the draft escape hatch moves up to here. */}
          <SaveDraftButton />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
