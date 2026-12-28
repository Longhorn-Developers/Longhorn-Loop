// Publishing the create wizard's answers (POST /events/create).
//
// Lifted out of the old Optional Extras screen in LOOP-397, when that step was
// folded into Event details and the timing step became the last one. The
// posting logic did not change -- it moved so the step that owns the Post
// button (today the placeholder timing step, after LOOP-398 its replacement)
// can call it without carrying a hundred lines of mutation and cache
// invalidation that have nothing to do with picking a date.
//
// LOOP-399: called from "Review & post", and a series goes over as ONE
// request (createEventForm adds `occurrences`). Success no longer jumps to
// Home with a modal: it snapshots what was posted into CreateEventContext and
// the create tab swaps to the "Posted" screen, which lists the dates.

import { buildCreateEventForm } from '@/app/components/create-event/createEventForm';
import { parseCapacityInput } from '@/app/components/org/EditEventOverlay';
import { useCreateEvent } from '@/app/context/CreateEventContext';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { ApiError, api } from '@/app/lib/api';
import * as haptics from '@/app/lib/haptics';
import { suspendedMessage, type Moderated } from '@/app/lib/moderationAlert';
import {
  events as eventsKeys,
  feed as feedKeys,
  org as orgKeys,
  user as userKeys,
} from '@/app/lib/queryKeys';
import { MAX_EVENT_CAPACITY } from '@/shared/eventStatus';
import { checkExternalUrlInput } from '@/shared/externalUrl';
import { moderationNotice } from '@/shared/moderation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Alert } from 'react-native';

/**
 * POST /events/create. `event` is the (first) created event in full; a series
 * (LOOP-399) adds every id in date order and the shared series id.
 */
type CreateEventResponse = {
  event: { id?: number } | null;
  event_ids?: number[];
  series_id?: string;
} & Moderated;

function getCreateEventErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message === 'AUTH_REQUIRED') {
    return 'Please sign in before posting an event.';
  }
  if (error instanceof Error && error.message === 'MISSING_REQUIRED_FIELDS') {
    return 'Add an event title and start time before posting.';
  }
  if (error instanceof Error && error.message === 'IMAGE_READ_FAILED') {
    return 'Could not read the selected image. Try choosing it again.';
  }
  if (error instanceof ApiError) {
    const refused = suspendedMessage(error);
    if (refused) return refused;
    if (error.status === 401) return 'Please sign in again before posting this event.';
    if (error.body && typeof error.body === 'object' && 'fields' in error.body) {
      const fields = (error.body as { fields?: Record<string, string> }).fields;
      const firstError = fields ? Object.values(fields)[0] : null;
      if (firstError) return firstError;
    }
    return error.message;
  }
  return 'Something went wrong while posting your event. Please try again.';
}

/**
 * `post()` validates, then publishes; `isPending` is for the button label.
 *
 * The checks in post() repeat ones the server makes. They are here so the
 * officer gets a sentence naming the field instead of a 400 -- and the RSVP
 * link in particular is now entered on step 4, two screens before Post, so
 * the alert has to say which field it means.
 */
export function usePostEvent() {
  const { data, reset, occurrences, setPosted } = useCreateEvent();
  const { data: onboarding } = useOnboarding();
  const queryClient = useQueryClient();
  const token = onboarding.token || null;

  const createEvent = useMutation<CreateEventResponse>({
    mutationFn: async () => {
      if (!token) throw new Error('AUTH_REQUIRED');
      if (!data.title.trim() || !data.startDatetime) throw new Error('MISSING_REQUIRED_FIELDS');
      const form = await buildCreateEventForm(data);
      return api.postForm<CreateEventResponse>('/events/create', form, {
        token,
      });
    },
    onSuccess: async (response) => {
      if (!moderationNotice(response.moderation)) haptics.success();
      const postedAsOrgId = data.poster?.kind === 'org' ? data.poster.id : null;
      // Taken before reset() empties the draft: the Posted screen describes
      // these, not the blank wizard behind it.
      const eventIds =
        response.event_ids ?? (typeof response.event?.id === 'number' ? [response.event.id] : []);
      const summary = {
        title: data.title.trim(),
        eventIds,
        // What the server accepted is exactly this list (one row per entry,
        // same order), so it can stand in for re-reading N events back.
        occurrences: eventIds.length > 1 ? occurrences : occurrences.slice(0, 1),
        allDay: data.allDay,
        // Only a rule the list still matches: once a date was removed or
        // added, "every Tuesday" is no longer true of what was posted.
        repeat: data.excludedDates.length > 0 || data.addedDates.length > 0 ? null : data.repeat,
        moderation: response.moderation ?? null,
      };
      // Every key below is a list or prefix, so one pass covers a series of
      // 52 as well as a single event -- nothing here is per-id.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: eventsKeys.lists() }),
        queryClient.invalidateQueries({ queryKey: feedKeys.all }),
        // The profile's Posted grid reads /users/me/events, which is keyed
        // under `user` -- not `events`. Without this the event you just posted
        // is missing from your own profile until something else happens to
        // refetch, and the modal's "View Event in Profile" lands on a grid
        // that does not have it. myEventsAll is the prefix, so every
        // tab/search/filter combination in the cache goes at once.
        queryClient.invalidateQueries({ queryKey: userKeys.myEventsAll() }),
        // Same argument for the org console when the event was posted as an
        // org (LOOP-281): its Events tab, its public profile grid and its
        // analytics all cache per search/filter/sort combination, so each goes
        // by prefix. Without this the console only picks the event up on the
        // next cold fetch, which reads as the event having not been created.
        ...(postedAsOrgId
          ? [
              queryClient.invalidateQueries({ queryKey: orgKeys.eventsAll(postedAsOrgId) }),
              queryClient.invalidateQueries({ queryKey: orgKeys.publicEventsAll(postedAsOrgId) }),
              queryClient.invalidateQueries({ queryKey: orgKeys.analyticsAll(postedAsOrgId) }),
              queryClient.invalidateQueries({ queryKey: orgKeys.mine() }),
            ]
          : []),
      ]);
      reset();
      setPosted(summary);
    },
    onError: (error) => {
      if (__DEV__) {
        console.error('Create event failed', error);
      }
      Alert.alert('Could not post event', getCreateEventErrorMessage(error));
    },
  });

  const post = () => {
    if (createEvent.isPending) return;
    if (!token) {
      Alert.alert('Sign in required', 'Please sign in before posting an event.');
      return;
    }
    if (!data.title.trim() || !data.startDatetime) {
      Alert.alert('Missing details', 'Add an event title and start time before posting.');
      return;
    }
    // The hint under the field already says what's wrong; this stops a post
    // that would otherwise 400 on the same rule server-side.
    const rsvp = checkExternalUrlInput(data.rsvpUrl);
    if (rsvp.kind === 'invalid') {
      Alert.alert('Check the RSVP link', `${rsvp.reason} (Event details → More options)`);
      return;
    }
    if (parseCapacityInput(data.capacity) === 'invalid') {
      Alert.alert('Check the capacity', `Use a whole number from 1 to ${MAX_EVENT_CAPACITY}.`);
      return;
    }
    createEvent.mutate();
  };

  return { post, isPending: createEvent.isPending, token };
}
