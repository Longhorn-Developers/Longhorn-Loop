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
import Spinner from '@/app/components/Spinner';
import ChevronRightIcon from '@/assets/images/chevron-right.svg';
import {
  LinkSimpleIcon,
  MagnifyingGlassIcon,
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
import React, { useRef, useState } from 'react';
import {
  Alert,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  Text,
  TextInput,
  View,
  type ScrollViewInstance,
  type TextInputInstance,
  type TextStyle,
} from 'react-native';
import type { SvgProps } from 'react-native-svg';

/** A host View's instance, for measureLayout. */
type HostView = React.ComponentRef<typeof View>;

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
 * Each section is its own card: an orange glyph in a brand-tinted tile on the
 * left, the label and the control to its right. Google Calendar's editor gave
 * the icon column; the cards are what separate the sections.
 *
 * Card: 16 padding on every side, 16 corners, a 1pt low-contrast edge on the
 * surface colour (a step above the page in dark; in light both are white and
 * the edge does the separating), 12 between cards. No shadow: a stack of
 * shadowed cards read heavy. The icon is a bare 17pt orange glyph in a
 * fixed 20 x 19 slot -- the height of the 16pt label's line -- so it sits
 * level with the label like Google Calendar's editor, rather than a tinted
 * tile that outweighed the text. The slot never shrinks and the content
 * column flexes, 12 apart, so long text can't push the icon to the edge.
 *
 * The edge turns red when the section is invalid. Focus shows on the input
 * itself (see fieldClass), not on the card.
 */
type SectionState = 'idle' | 'invalid';

/** The label's line height: the icon slot matches it so the two sit level. */
const ICON_SLOT_H = 19;
const ICON_SLOT_W = 20;
const ICON_SIZE = 17;

/** ScrollView top padding; reveal() adds it back to measured positions. */
const CONTENT_PAD_TOP = 8;
/** Room kept above a revealed field for its label (19 line + 8 gap + air). */
const REVEAL_ABOVE = 36;
/** Room kept below it for a FieldError line. */
const REVEAL_BELOW = 28;
/** When no keyboardDidShow arrives (web, hardware keyboard). */
const REVEAL_FALLBACK_MS = 350;

function SectionCard({
  Icon,
  state = 'idle',
  centered = false,
  children,
}: {
  Icon: React.ComponentType<IconProps>;
  state?: SectionState;
  /** Centre the content on the tile, for a header-only card (More options). */
  centered?: boolean;
  children: React.ReactNode;
}) {
  const colors = useThemeColors();
  return (
    <View
      className={`mt-[12px] flex-row gap-[12px] rounded-[16px] border bg-lhlSurface p-[16px] ${
        state === 'invalid' ? 'border-lhlDestructiveRed' : 'border-lhlBorderSoft'
      } ${centered ? 'items-center' : 'items-start'}`}
    >
      <View
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        className="shrink-0 items-center justify-center"
        style={{ width: ICON_SLOT_W, height: ICON_SLOT_H }}
      >
        <Icon size={ICON_SIZE} color={colors.accent} />
      </View>
      <View className="min-w-0 flex-1">{children}</View>
    </View>
  );
}

/**
 * A text input inside a card: a subtle fill (surface-muted, a step off the
 * card in both themes) on 10pt corners, so a field reads as a place to type
 * and entered text sits apart from the label. No outline on focus -- the
 * caret and keyboard already say where you are typing, and an orange ring
 * read as an error. The 1pt edge is clear except when invalid (red), and
 * always present so the error state never shifts the layout.
 */
function fieldClass({ invalid = false }: { invalid?: boolean }): string {
  const edge = invalid ? 'border-lhlDestructiveRed' : 'border-transparent';
  return `rounded-[10px] border bg-lhlSurfaceGrey ${edge}`;
}

/** A field: 16pt label on a 19pt line, its control 8 below (Input at y=27). */
function Field({
  Icon,
  label,
  required = false,
  state,
  children,
}: {
  Icon: React.ComponentType<IconProps>;
  label: string;
  required?: boolean;
  state?: SectionState;
  children: React.ReactNode;
}) {
  return (
    <SectionCard Icon={Icon} state={state}>
      <Text className="mb-[8px] font-roboto-semibold text-[16px] leading-[19px] text-lhlInk">
        {label}
        {required ? <RequiredMark /> : null}
      </Text>
      {children}
    </SectionCard>
  );
}

/**
 * A "More options" row, Google Calendar style: a compact line inside the More
 * options card rather than a card of its own -- an icon, the title over a
 * one-line hint, and a chevron, with a hairline divider above each row. The
 * icon sits in a fixed 20pt slot and the copy 12 after it, so the three rows
 * line up exactly.
 *
 * The chevron points right while closed and turns down while its editor is
 * showing: these open in place, not on a new screen (a whole screen for one
 * URL field would be the extra step this design removed).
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
    <View className="border-t border-lhlBorderSoft">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${title}. ${hint}`}
        onPress={() => {
          haptics.tap();
          onToggle();
        }}
        className="min-h-[56px] flex-row items-center gap-[12px] py-[10px]"
      >
        <View className="w-[20px] items-center">
          <Icon width={20} height={20} color={colors.inkSecondary} />
        </View>
        <View className="min-w-0 flex-1">
          <Text
            numberOfLines={1}
            className="font-roboto-medium text-[15px] leading-[18px] text-lhlInk"
          >
            {title}
          </Text>
          <Text
            numberOfLines={1}
            className="mt-[2px] font-roboto text-[13px] leading-[16px] text-lhlSecondaryTextGrey"
          >
            {hint}
          </Text>
        </View>
        <View style={{ transform: [{ rotate: open ? '90deg' : '0deg' }] }}>
          <ChevronRightIcon width={16} height={17} color={colors.inkMuted} />
        </View>
      </Pressable>
      {open ? <View className="pb-[14px]">{children}</View> : null}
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

  /**
   * Tapping a field scrolls it into view above the keyboard, so nobody has to
   * scroll down to see what they are typing (most of all the description box
   * and the RSVP link, which sit under where the keyboard lands).
   *
   * Waits for keyboardDidShow, because the KeyboardAvoidingView only shrinks
   * the ScrollView once the keyboard is up -- measured earlier, the visible
   * height is still the full screen and nothing seems to need scrolling. When
   * the keyboard is already up (moving field to field) it runs at once. A
   * timer covers the cases with no keyboard event (web, hardware keyboard).
   *
   * Scrolls only as far as needed: the field and its label (REVEAL_ABOVE)
   * plus room for an error line under it (REVEAL_BELOW). If a tall field
   * can't fit, its top wins, so the label and first lines stay on screen.
   */
  const scrollRef = useRef<ScrollViewInstance>(null);
  const contentRef = useRef<HostView>(null);
  const scrollY = useRef(0);
  const viewportH = useRef(0);
  const titleRef = useRef<TextInputInstance>(null);
  const descriptionRef = useRef<TextInputInstance>(null);
  const locationRef = useRef<HostView>(null);
  const rsvpRef = useRef<TextInputInstance>(null);

  // Takes a key, not the ref, and is only called from onFocus: refs are read
  // in the handler, never during render (React Compiler's rule).
  const reveal = (field: 'title' | 'description' | 'location' | 'rsvp') => {
    const run = () =>
      requestAnimationFrame(() => {
        const node = {
          title: titleRef,
          description: descriptionRef,
          location: locationRef,
          rsvp: rsvpRef,
        }[field].current;
        const content = contentRef.current;
        if (!node || !content) return;
        node.measureLayout(
          content,
          (_x: number, y: number, _w: number, h: number) => {
            // y is inside the content wrapper; the ScrollView's padding sits
            // above it.
            const top = CONTENT_PAD_TOP + y - REVEAL_ABOVE;
            const bottom = CONTENT_PAD_TOP + y + h + REVEAL_BELOW;
            const viewTop = scrollY.current;
            const viewBottom = viewTop + viewportH.current;
            let next: number | null = null;
            if (bottom > viewBottom) next = bottom - viewportH.current;
            if (top < (next ?? viewTop)) next = top;
            if (next !== null && Math.abs(next - viewTop) > 1) {
              scrollRef.current?.scrollTo({ y: Math.max(0, next), animated: true });
            }
          },
          () => {},
        );
      });
    if (Keyboard.isVisible()) {
      run();
      return;
    }
    let done = false;
    const once = () => {
      if (done) return;
      done = true;
      sub.remove();
      clearTimeout(timer);
      run();
    };
    const sub = Keyboard.addListener('keyboardDidShow', once);
    const timer = setTimeout(once, REVEAL_FALLBACK_MS);
  };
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

  /**
   * The flyer tile shows the ring Spinner while a photo is on its way: from the
   * tap until the picker returns (the permission prompt and the picker take a
   * beat to appear, and after a crop iOS spends a moment writing the file),
   * then until expo-image has decoded the pick (`imageLoading`, cleared by the
   * Image's onLoadEnd). Without it the tile sat unchanged and looked like the
   * tap had missed. `pickerBusy` also swallows a second tap mid-pick.
   */
  const [pickerBusy, setPickerBusy] = useState(false);
  const [imageLoading, setImageLoading] = useState(false);

  const onUpload = async () => {
    if (pickerBusy) return;
    setPickerBusy(true);
    try {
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
      if (asset?.uri && asset.uri !== data.imageUrl) {
        setImageLoading(true);
        update({
          imageUrl: asset.uri,
          imageName: asset.fileName ?? null,
          imageMimeType: asset.mimeType ?? null,
        });
      }
    } finally {
      setPickerBusy(false);
    }
  };
  const flyerLoading = pickerBusy || imageLoading;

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
          ref={scrollRef}
          onScroll={(e) => {
            scrollY.current = e.nativeEvent.contentOffset.y;
          }}
          scrollEventThrottle={16}
          onLayout={(e) => {
            viewportH.current = e.nativeEvent.layout.height;
          }}
          // 20pt gutters (Content children at x=20 of a 402 frame). The bottom
          // 24 is the Figma's gap from the button to the nav spacer; the tab
          // bar's own clearance is added by the create tab (LOOP-328).
          contentContainerStyle={{
            paddingHorizontal: 20,
            paddingTop: CONTENT_PAD_TOP,
            paddingBottom: 24,
          }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Measuring frame for reveal(): measureLayout needs a host view. */}
          <View ref={contentRef}>
            <CreateStepHeader
              variant="refreshed"
              title="Event details"
              subtitle="Just the essentials. You can add more after posting."
            />

            <Field
              Icon={TextTIcon}
              label="Event title"
              required
              state={attempted && missingTitle ? 'invalid' : 'idle'}
            >
              <TextInput
                ref={titleRef}
                onFocus={() => reveal('title')}
                accessibilityLabel="Event title"
                value={data.title}
                onChangeText={(text) => update({ title: text })}
                placeholder="Weekly Build Night"
                placeholderTextColor={colors.inkMuted}
                maxLength={TITLE_MAX}
                returnKeyType="next"
                // Next goes straight to the description, keeping the keyboard
                // up; its onFocus then scrolls it into view like a tap does.
                submitBehavior="submit"
                onSubmitEditing={() => descriptionRef.current?.focus()}
                className={`h-[44px] px-[12px] font-roboto text-[16px] text-lhlInk ${fieldClass({
                  invalid: attempted && missingTitle,
                })}`}
                style={SINGLE_LINE}
              />
              <FieldError show={attempted && missingTitle} message="Add a title for your event." />
            </Field>

            <Field
              Icon={TextAlignLeftIcon}
              label="Description"
              required
              state={attempted && missingDescription ? 'invalid' : 'idle'}
            >
              <TextInput
                ref={descriptionRef}
                onFocus={() => reveal('description')}
                accessibilityLabel="Event description"
                value={data.description}
                onChangeText={(text) => update({ description: text })}
                placeholder="What should people expect? Who is it for?"
                placeholderTextColor={colors.inkMuted}
                maxLength={DESCRIPTION_MAX}
                multiline
                textAlignVertical="top"
                // Five lines tall to start (120 = 5 x 20 + 2 x 10 padding), so
                // the box reads as the place for a paragraph, not one line; it
                // still grows with the text. minHeight is also set as a plain
                // style so the size doesn't depend on NativeWind's class mapping
                // for a multiline TextInput.
                style={{ minHeight: 120 }}
                className={`min-h-[120px] px-[12px] py-[10px] font-roboto text-[16px] leading-[20px] text-lhlInk ${fieldClass(
                  { invalid: attempted && missingDescription },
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
              {/* The location box, 12 under the chips: a search glyph for a place,
                a link glyph for a meeting URL. */}
              <View
                ref={locationRef}
                className={`mt-[12px] h-[44px] flex-row items-center gap-[8px] px-[12px] ${fieldClass({})}`}
              >
                {isOnline ? (
                  <LinkSimpleIcon size={18} color={colors.inkSecondary} />
                ) : (
                  <MagnifyingGlassIcon size={18} color={colors.inkSecondary} />
                )}
                <TextInput
                  onFocus={() => reveal('location')}
                  accessibilityLabel={isOnline ? 'Meeting link' : 'Location'}
                  value={data.locationFull}
                  onChangeText={(text) => update({ locationFull: text })}
                  placeholder={LOCATION_PLACEHOLDER[data.venueType]}
                  placeholderTextColor={colors.inkMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType={isOnline ? 'url' : 'default'}
                  className="h-full flex-1 font-roboto text-[16px] text-lhlInk"
                  style={SINGLE_LINE}
                />
              </View>
            </Field>

            <Field
              Icon={TagIcon}
              label="Event type"
              required
              state={attempted && missingType ? 'invalid' : 'idle'}
            >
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
            <SectionCard Icon={SlidersHorizontalIcon} centered={!moreOpen}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: moreOpen }}
                onPress={() => {
                  haptics.tap();
                  setMoreOpen((open) => !open);
                }}
                // The Pressable itself is the 44 target (app/lib/sizing.ts);
                // the negative margin hands back the 19pt row the frame draws.
                className="-my-[12.5px] min-h-tap flex-row items-center justify-between"
              >
                <Text className="font-roboto-semibold text-[16px] leading-[19px] text-lhlInk">
                  More options
                </Text>
                <View style={{ transform: [{ rotate: moreOpen ? '-90deg' : '90deg' }] }}>
                  {/* Down while closed, up while open. */}
                  <ChevronRightIcon width={18} height={19} color={colors.inkMuted} />
                </View>
              </Pressable>

              {moreOpen ? (
                <View className="mt-[14px]">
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
                        accessibilityState={{ busy: flyerLoading }}
                        // Filled like the text fields, its dashed edge kept:
                        // that is what says "tap to add" before there's a photo.
                        className={`h-[160px] items-center justify-center overflow-hidden rounded-[10px] ${
                          data.imageUrl
                            ? 'bg-lhlSurfaceGrey'
                            : 'border border-dashed border-lhlBorderSoft bg-lhlSurfaceGrey'
                        }`}
                      >
                        {data.imageUrl ? (
                          <Image
                            accessible={false}
                            importantForAccessibility="no"
                            source={{ uri: data.imageUrl }}
                            style={{ width: '100%', height: '100%' }}
                            contentFit="cover"
                            onLoadEnd={() => setImageLoading(false)}
                          />
                        ) : flyerLoading ? null : (
                          <View className="items-center gap-[8px]">
                            <ImagePlusIcon width={22} height={22} color={colors.ink} />
                            <Text className="font-roboto text-[14px] text-lhlInk">
                              Tap to Upload
                            </Text>
                          </View>
                        )}
                        {flyerLoading ? (
                          <View
                            pointerEvents="none"
                            className="absolute inset-0 items-center justify-center"
                          >
                            <Spinner size={32} strokeWidth={3} />
                          </View>
                        ) : null}
                      </Pressable>
                      {data.imageUrl ? (
                        // Scrim disc, not a themed surface: it sits on whatever
                        // photo was picked, and a light chip vanishes on a pale
                        // flyer.
                        // The disc stays 28 at 8pt in from the corner; the
                        // Pressable is a 44 box around it (app/lib/sizing.ts),
                        // which lands flush with the tile's corner.
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel="Remove flyer image"
                          onPress={() => {
                            haptics.tap();
                            setImageLoading(false);
                            update({ imageUrl: null, imageName: null, imageMimeType: null });
                          }}
                          className="absolute right-0 top-0 h-tap w-tap items-center justify-center"
                        >
                          {({ pressed }) => (
                            <View
                              className={`h-[28px] w-[28px] items-center justify-center rounded-full ${
                                pressed ? 'bg-lhlScrim/80' : 'bg-lhlScrim/55'
                              }`}
                            >
                              <Text className="font-roboto-semibold text-[15px] leading-[17px] text-white">
                                ✕
                              </Text>
                            </View>
                          )}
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
                      ref={rsvpRef}
                      onFocus={() => reveal('rsvp')}
                      accessibilityLabel="RSVP link"
                      value={data.rsvpUrl}
                      onChangeText={(text) => update({ rsvpUrl: text })}
                      placeholder="tickets.example.com/your-event"
                      placeholderTextColor={colors.inkMuted}
                      autoCapitalize="none"
                      autoCorrect={false}
                      keyboardType="url"
                      className={`h-[44px] px-[12px] font-roboto text-[16px] text-lhlInk ${fieldClass(
                        {
                          invalid: attempted && rsvpInvalid,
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
                      data.benefits.length > 0
                        ? data.benefits.join(', ')
                        : 'Free food, swag, prizes'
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
            </SectionCard>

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
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
