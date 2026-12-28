import type { ModerationResult } from '@/shared/moderation';
import {
  expandSchedule,
  type DateKey,
  type Occurrence,
  type RepeatRule,
} from '@/shared/eventRecurrence';
import type { EventTypeId } from '@/shared/eventTypes';
import { DEFAULT_VENUE_TYPE, type VenueType } from '@/shared/venueType';
import React, { createContext, useContext, useMemo, useRef, useState } from 'react';

export type PosterKind = 'personal' | 'org';

export interface CreateEventPoster {
  kind: PosterKind;
  id: string;
  name: string;
  role: string;
}

// IDs mirror InterestCategory ids from app/lib/interestCategories.ts.
// Keep the two lists in sync as step 3 of the flow picks tags from the
// category whose id equals the selected DiscoveryBucketId.
export type DiscoveryBucketId =
  | 'music'
  | 'performing'
  | 'arts'
  | 'sports'
  | 'food'
  | 'tech'
  | 'science'
  | 'education'
  | 'outdoors'
  | 'gaming'
  | 'social'
  | 'health'
  | 'business'
  | 'travel'
  | 'nightlife'
  | 'spirituality';

export const MAX_INTEREST_TAGS = 5;

// Re-exported from shared/ (LOOP-274): the Worker validates event_type against
// the same list, so a type added on one side only is a compile error, not a
// 400 at submit time.
export type { EventTypeId };

export interface CreateEventData {
  poster: CreateEventPoster | null;
  discoveryBucket: DiscoveryBucketId | null;
  interestTags: string[];
  title: string;
  description: string;
  eventType: EventTypeId | null;
  /**
   * The first (or only) occurrence. Always a start AND an end since LOOP-398:
   * the refreshed step draws both rows and fills the end in an hour after the
   * start, so the old Single Day / Date Range switch (`dateMode`) -- which
   * existed only to decide whether an end was asked for -- is gone. A
   * multi-day event is simply an Ends date after the Starts date.
   */
  startDatetime: string | null;
  endDatetime: string | null;
  /** Midnight to 23:59:59 Austin time; the time pills and Duration hide. */
  allDay: boolean;
  /**
   * The series rule from the Repeat sheet, or null for "Does not repeat".
   * Mutually exclusive with pickedDates: choosing one clears the other, so
   * the expansion never has to decide which of two answers wins.
   */
  repeat: RepeatRule | null;
  /** "Select multiple dates" (the Pick dates sheet). Empty when unused. */
  pickedDates: DateKey[];
  /** Rule dates removed from the series list with a row's X. */
  excludedDates: DateKey[];
  /** Dates added to a rule's series with "Add a date". */
  addedDates: DateKey[];
  locationFull: string;
  /** In-person vs online. Required by the server since LOOP-260. */
  venueType: VenueType;
  rsvpUrl: string;
  /**
   * Max attendees as typed (LOOP-365). A string, not a number, so a half-typed
   * or cleared field round-trips; "" means no limit. Parsed and range-checked
   * by parseCapacityInput at submit, the same rule the edit overlay uses.
   */
  capacity: string;
  /**
   * The org points category (LOOP-379): what checking in earns, or what a
   * member may request with a photo. Only sent when posting as an org.
   */
  pointCategoryId: number | null;
  /** Perks offered at the event -- writes event_benefits (LOOP-259). */
  benefits: string[];
  imageUrl: string | null;
  imageName: string | null;
  imageMimeType: string | null;
}

// The five steps of the flow, in order (LOOP-397). The create tab renders the
// component for the current step; advancing/going back moves through this
// list rather than pushing routes, so the tab bar stays mounted the whole time.
//
// There used to be six: Details, then When, then an "Optional Extras" step
// holding venue, location, flyer, perks, RSVP link and capacity. The refreshed
// Figma (section 7, "Create event -- refreshed") folds venue + location into
// Details as "Where", tucks flyer / RSVP / perks under a collapsible "More
// options" on the same step, and leaves timing as the last step on its own.
//
// `whenIsIt` is the timing step (LOOP-398: single event, repeat rule or picked
// dates). Posting happens one screen later, on Review & post -- see
// CREATE_EVENT_SCREENS.
export const CREATE_EVENT_STEPS = [
  'whosPosting',
  'discoveryBucket',
  'interestTags',
  'eventDetails',
  'whenIsIt',
] as const;

export type CreateEventStep = (typeof CREATE_EVENT_STEPS)[number];

/**
 * The name of each step, read out by a screen reader on its progress segment.
 *
 * No longer drawn: the refreshed design's progress bar is five bare segments
 * (LOOP-397), with the step's full title right underneath it. The names stay
 * so a VoiceOver user tapping a completed segment still hears where it goes.
 */
export const CREATE_EVENT_STEP_LABELS: Record<CreateEventStep, string> = {
  whosPosting: 'Poster',
  discoveryBucket: 'Category',
  interestTags: 'Tags',
  eventDetails: 'Details',
  whenIsIt: 'Date',
};

export const CREATE_EVENT_STEP_COUNT = CREATE_EVENT_STEPS.length;

/**
 * Every screen the wizard walks through: the five numbered steps, then
 * "Review & post" (LOOP-399). `stepIndex` indexes THIS list.
 *
 * Review is a screen and not a sixth step because the Figma draws it as one:
 * no progress bar, "ALMOST DONE" where the "STEP N OF 5" eyebrow would be. So
 * the numbered steps (and every "OF 5" counted from CREATE_EVENT_STEPS) stay
 * five, while Continue, Back and the edge swipe treat Review as the next
 * screen like any other -- which they could not if it were a modal flag the
 * way `previewing` is.
 */
export const CREATE_EVENT_SCREENS = [...CREATE_EVENT_STEPS, 'review'] as const;

export type CreateEventScreen = (typeof CREATE_EVENT_SCREENS)[number];

/** Index of Review & post in CREATE_EVENT_SCREENS. */
export const REVIEW_SCREEN_INDEX = CREATE_EVENT_SCREENS.indexOf('review');

/**
 * What the "Posted" screen shows (LOOP-399): a snapshot taken when the post
 * succeeds, because reset() clears the draft in the same moment -- the
 * screen describes what WAS posted, and must not read the empty wizard that
 * is now underneath it.
 */
export interface PostedSummary {
  title: string;
  /** The created events' ids, in date order (one for a single event). */
  eventIds: number[];
  occurrences: Occurrence[];
  allDay: boolean;
  repeat: RepeatRule | null;
  /** Set when the post was held back (LOOP-402); the screen says so instead. */
  moderation: ModerationResult | null;
}

interface CreateEventContextType {
  data: CreateEventData;
  /**
   * Every event the draft will create, expanded from the timing fields in
   * Austin time (shared/eventRecurrence.ts). Empty until a start is set; one
   * entry for a single event.
   *
   * THE HAND-OFF TO LOOP-399, which posts a series: it reads this list rather
   * than re-expanding the rule, so what gets created is exactly the "Dates in
   * this series" list the officer was shown. Derived (memoised from `data`)
   * rather than stored next to it, so it cannot go stale when the start time
   * or the rule changes and some code path forgets to recompute it.
   */
  occurrences: Occurrence[];
  update: (partial: Partial<CreateEventData>) => void;
  reset: () => void;
  /**
   * Whether leaving now would lose anything typed or chosen. Who is posting
   * doesn't count: step 1 can fill it in by itself, and it is one tap to redo.
   */
  hasProgress: boolean;
  /** Index into CREATE_EVENT_STEPS of the step currently shown. */
  stepIndex: number;
  step: CreateEventScreen;
  goNext: () => void;
  goBack: () => void;
  /**
   * Jump straight to an earlier step, for tapping a completed segment.
   *
   * BACKWARDS ONLY. Forward movement stays with Continue, which is where each
   * step's validation lives -- letting a tap skip ahead would walk past the
   * check that the current step is even answered.
   */
  goToStep: (index: number) => void;
  /**
   * An Edit link on Review & post (LOOP-399): goToStep, plus a promise that
   * Continue on that step comes straight back to Review instead of walking
   * through every step in between, all of which are already answered.
   */
  editFromReview: (index: number) => void;
  /** The success screen's snapshot, or null while the wizard is showing. */
  posted: PostedSummary | null;
  setPosted: (posted: PostedSummary | null) => void;
  /**
   * Which way the last move went.
   *
   * Every step is a separate mount, so the indicator has no memory of where it
   * was a moment ago -- it has to be told. Without this it replays its "the
   * current bar fills in" entrance every time, including on the way BACK,
   * where the bar you are landing on was already full and visibly empties
   * before refilling.
   */
  stepDirection: 'forward' | 'backward' | 'none';
  /**
   * Whether the draft preview is open over the wizard.
   *
   * Deliberately NOT a sixth entry in CREATE_EVENT_STEPS: the preview is not
   * a step you complete, it is a look at what you already have. Putting it in
   * that list would make the header read "STEP 6 OF 6", let Back walk into it
   * from the last step, and make the linear index mean two different things.
   */
  previewing: boolean;
  setPreviewing: (previewing: boolean) => void;
}

const DEFAULT_DATA: CreateEventData = {
  poster: null,
  discoveryBucket: null,
  interestTags: [],
  title: '',
  description: '',
  eventType: null,
  startDatetime: null,
  endDatetime: null,
  allDay: false,
  repeat: null,
  pickedDates: [],
  excludedDates: [],
  addedDates: [],
  locationFull: '',
  venueType: DEFAULT_VENUE_TYPE,
  rsvpUrl: '',
  capacity: '',
  pointCategoryId: null,
  benefits: [],
  imageUrl: null,
  imageName: null,
  imageMimeType: null,
};

const CreateEventContext = createContext<CreateEventContextType>({
  data: DEFAULT_DATA,
  occurrences: [],
  update: () => {},
  reset: () => {},
  hasProgress: false,
  stepIndex: 0,
  step: CREATE_EVENT_STEPS[0],
  goNext: () => {},
  goBack: () => {},
  goToStep: () => {},
  editFromReview: () => {},
  posted: null,
  setPosted: () => {},
  stepDirection: 'none',
  previewing: false,
  setPreviewing: () => {},
});

export function CreateEventProvider({ children }: { children: React.ReactNode }) {
  const [data, setData] = useState<CreateEventData>(DEFAULT_DATA);
  const [stepIndex, setStepIndex] = useState(0);
  // A ref, not state: it is read during the render that the step change
  // triggers, and it should never cause a render of its own.
  const stepDirection = useRef<'forward' | 'backward' | 'none'>('none');
  const [previewing, setPreviewing] = useState(false);
  const [posted, setPosted] = useState<PostedSummary | null>(null);
  /**
   * The step an Edit link on Review jumped to, or null. Continue from that
   * step -- or from any later one -- returns to Review. "Or later" because a
   * step can hand off backwards (step 3's Change goes to step 2): Continue on
   * step 2 then walks forward to step 3 as usual, since the bucket change
   * cleared the tags and step 3 has to be answered again before Review.
   */
  const reviewReturn = useRef<number | null>(null);

  const occurrences = useMemo(
    () =>
      data.startDatetime
        ? expandSchedule({
            startIso: data.startDatetime,
            endIso: data.endDatetime,
            allDay: data.allDay,
            repeat: data.repeat,
            pickedDates: data.pickedDates,
            excludedDates: data.excludedDates,
            addedDates: data.addedDates,
          })
        : [],
    [
      data.startDatetime,
      data.endDatetime,
      data.allDay,
      data.repeat,
      data.pickedDates,
      data.excludedDates,
      data.addedDates,
    ],
  );

  const update = (partial: Partial<CreateEventData>) => {
    setData((prev) => ({ ...prev, ...partial }));
  };

  // Reset clears both the draft and the step, so the next visit starts fresh.
  const reset = () => {
    setData(DEFAULT_DATA);
    setStepIndex(0);
    stepDirection.current = 'none';
    reviewReturn.current = null;
    // `posted` is deliberately NOT cleared: reset() runs as the post succeeds,
    // which is exactly when the Posted screen goes up over the fresh wizard.
    // Otherwise posting from a preview-then-back flow leaves previewing true,
    // and the next event you create opens straight into a preview of nothing.
    setPreviewing(false);
  };

  const goNext = () => {
    stepDirection.current = 'forward';
    const target = reviewReturn.current;
    setStepIndex((i) => {
      if (target !== null && i >= target) {
        reviewReturn.current = null;
        return REVIEW_SCREEN_INDEX;
      }
      return Math.min(i + 1, CREATE_EVENT_SCREENS.length - 1);
    });
  };

  const goBack = () => {
    stepDirection.current = 'backward';
    setStepIndex((i) => Math.max(i - 1, 0));
  };

  const goToStep = (index: number) => {
    stepDirection.current = 'backward';
    setStepIndex((i) => (index >= 0 && index < i ? index : i));
  };

  const editFromReview = (index: number) => {
    reviewReturn.current = index;
    goToStep(index);
  };

  return (
    <CreateEventContext.Provider
      value={{
        data,
        occurrences,
        update,
        reset,
        hasProgress: JSON.stringify({ ...data, poster: null }) !== JSON.stringify(DEFAULT_DATA),
        stepIndex,
        step: CREATE_EVENT_SCREENS[stepIndex],
        goNext,
        goBack,
        goToStep,
        editFromReview,
        posted,
        setPosted,
        // Reading a ref in render, deliberately. The direction is only ever
        // written immediately before a setStepIndex in the same handler, so
        // the re-render that publishes a new stepIndex is the one that reads
        // the fresh direction — they cannot go out of step. It is a ref rather
        // than state precisely so it does NOT trigger a render of its own,
        // which would animate the wizard twice per navigation.
        // eslint-disable-next-line react-hooks/refs
        stepDirection: stepDirection.current,
        previewing,
        setPreviewing,
      }}
    >
      {children}
    </CreateEventContext.Provider>
  );
}

export function useCreateEvent() {
  return useContext(CreateEventContext);
}
