import type { EventTypeId } from '@/shared/eventTypes';
import { DEFAULT_VENUE_TYPE, type VenueType } from '@/shared/venueType';
import React, { createContext, useContext, useRef, useState } from 'react';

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

export type DateMode = 'single' | 'range';

export interface CreateEventData {
  poster: CreateEventPoster | null;
  discoveryBucket: DiscoveryBucketId | null;
  interestTags: string[];
  title: string;
  description: string;
  eventType: EventTypeId | null;
  dateMode: DateMode;
  startDatetime: string | null;
  endDatetime: string | null;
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
// THE SEAM FOR LOOP-398. `whenIsIt` is the timing step and, for now, also the
// one that posts: it carries the old date/time inputs plus capacity, points
// category, Preview and Post so a fresh event can still be published end to
// end. LOOP-398 replaces its body with the new single/series timing UI; the
// posting itself lives in usePostEvent so that rewrite does not have to move it.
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

interface CreateEventContextType {
  data: CreateEventData;
  update: (partial: Partial<CreateEventData>) => void;
  reset: () => void;
  /** Index into CREATE_EVENT_STEPS of the step currently shown. */
  stepIndex: number;
  step: CreateEventStep;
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
  dateMode: 'single',
  startDatetime: null,
  endDatetime: null,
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
  update: () => {},
  reset: () => {},
  stepIndex: 0,
  step: CREATE_EVENT_STEPS[0],
  goNext: () => {},
  goBack: () => {},
  goToStep: () => {},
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

  const update = (partial: Partial<CreateEventData>) => {
    setData((prev) => ({ ...prev, ...partial }));
  };

  // Reset clears both the draft and the step, so the next visit starts fresh.
  const reset = () => {
    setData(DEFAULT_DATA);
    setStepIndex(0);
    stepDirection.current = 'none';
    // Otherwise posting from a preview-then-back flow leaves previewing true,
    // and the next event you create opens straight into a preview of nothing.
    setPreviewing(false);
  };

  const goNext = () => {
    stepDirection.current = 'forward';
    setStepIndex((i) => Math.min(i + 1, CREATE_EVENT_STEPS.length - 1));
  };

  const goBack = () => {
    stepDirection.current = 'backward';
    setStepIndex((i) => Math.max(i - 1, 0));
  };

  const goToStep = (index: number) => {
    stepDirection.current = 'backward';
    setStepIndex((i) => (index >= 0 && index < i ? index : i));
  };

  return (
    <CreateEventContext.Provider
      value={{
        data,
        update,
        reset,
        stepIndex,
        step: CREATE_EVENT_STEPS[stepIndex],
        goNext,
        goBack,
        goToStep,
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
