// The POST /events/create form body, built from the create wizard's answers.
//
// Its own module (LOOP-365) because two things submit it: Post (via
// usePostEvent, on Review & post since LOOP-399), and Save as draft on
// Event details and Review. A draft is the
// same form plus status=draft, so both go through this one builder rather
// than a second copy that would drift from it.

import { parseCapacityInput } from '@/app/components/org/EditEventOverlay';
import type { CreateEventData } from '@/app/context/CreateEventContext';
import { appendImageFile } from '@/app/lib/imageForm';
import { searchPlace } from '@/app/lib/localSearch';
import { expandSchedule } from '@/shared/eventRecurrence';
import { toExternalHttpUrl } from '@/shared/externalUrl';

function appendOptional(form: FormData, key: string, value: string | null | undefined) {
  const trimmed = value?.trim();
  if (trimmed) form.append(key, trimmed);
}

async function appendImageToForm(form: FormData, data: CreateEventData): Promise<void> {
  if (!data.imageUrl) return;
  await appendImageFile(form, 'image', {
    uri: data.imageUrl,
    name: data.imageName,
    mimeType: data.imageMimeType,
  });
}

/**
 * The POST /events/create body. Exported for SaveDraftButton (LOOP-365): a
 * draft is the same form with status=draft, so every field the officer has
 * filled so far is kept rather than re-listed in a second builder that would
 * drift from this one.
 */
export async function buildCreateEventForm(
  data: CreateEventData,
  options: { draft?: boolean } = {},
): Promise<FormData> {
  const form = new FormData();

  // The server relaxes its required fields to the title alone for a draft
  // (LOOP-360) and keeps it out of every feed until it is published.
  if (options.draft) form.append('status', 'draft');

  form.append('title', data.title.trim());
  // Who the wizard's first step said is posting (LOOP-281).
  //
  // This form never sent it. Step 1 asks the question, stores the answer in
  // CreateEventContext, and the preview screen reads poster.name off it -- but
  // the request went out with no poster at all, so the server fell back to the
  // caller's own name for host_organization_name and left
  // host_organization_id NULL. GET /orgs/:orgId/events filters on that column,
  // so an event an admin posted as their org appeared under Posted on their
  // personal profile and nowhere in the org console. The org side of the app
  // was effectively broken for anything created in-app.
  //
  // Only the id goes over the wire. The name is resolved from the
  // organizations row server-side: the client's copy is a display string from
  // a cached /orgs/mine response and would go stale the moment an org renamed
  // itself, and trusting it would let a caller label an event with any org
  // name they liked.
  if (data.poster?.kind === 'org') {
    form.append('host_organization_id', String(data.poster.id));
  }
  appendOptional(form, 'description', data.description);
  // The FIRST occurrence of the schedule, not the raw fields (LOOP-398). The
  // two differ for an all-day event (the raw start still carries whatever
  // time the pill last showed; the occurrence is Austin midnight) and for a
  // series whose start date was removed from it. The end is always sent now:
  // the step fills it in (start + 1 hr) rather than asking whether there is
  // one, and expandSchedule never yields an end before its start.
  //
  const occurrences = data.startDatetime
    ? expandSchedule({
        startIso: data.startDatetime,
        endIso: data.endDatetime,
        allDay: data.allDay,
        repeat: data.repeat,
        pickedDates: data.pickedDates,
        excludedDates: data.excludedDates,
        addedDates: data.addedDates,
      })
    : [];
  const first = occurrences[0];
  if (first) {
    form.append('start_datetime', first.startIso);
    form.append('end_datetime', first.endIso);
  }
  // A series (LOOP-399): every date, so the Worker writes one event per row
  // of the "Dates in this series" list in a single atomic request. The
  // top-level start/end above still go too -- a Worker that predates the
  // field ignores it and posts the first date, rather than failing.
  //
  // Never for a draft: the server refuses a series draft (the Drafts tab has
  // no notion of one), so Save as draft keeps the first date, as it always
  // has, and Review & post only offers it for a single event.
  if (occurrences.length > 1 && !options.draft) {
    form.append(
      'occurrences',
      JSON.stringify(
        occurrences.map((o) => ({ start_datetime: o.startIso, end_datetime: o.endIso })),
      ),
    );
  }
  appendOptional(form, 'location', data.locationFull);
  // Not appendOptional: the column is NOT NULL and the server validates the
  // value, so it is always sent.
  form.append('venue_type', data.venueType);
  // Resolve the typed location to coordinates now (iOS MKLocalSearch), so the
  // event is stored with a real pin instead of relying on a viewer to backfill
  // it later. No-op on non-iOS or when the place can't be resolved.
  //
  // Only for in-person events. An online event's "location" is a meeting link,
  // and geocoding a URL either misses or -- worse -- matches something and
  // drops a pin on a Zoom call. LOOP-275 makes the same point for the server
  // side: venue_type = 'online' has no physical location and must not be pinned.
  const location = data.venueType === 'in_person' ? data.locationFull.trim() : '';
  if (location) {
    const place = await searchPlace(location);
    if (place) {
      form.append('latitude', String(place.latitude));
      form.append('longitude', String(place.longitude));
    }
  }
  // Normalised, not raw (LOOP-282): "evenue.net/mha" goes over as
  // "https://evenue.net/mha". The server applies the same rule, so this is
  // belt-and-braces -- but it means the stored value is exactly what the
  // inline hint promised. onPost has already refused an invalid link.
  appendOptional(form, 'rsvp_url', toExternalHttpUrl(data.rsvpUrl));
  if (data.discoveryBucket) form.append('discoveryBucket', data.discoveryBucket);
  if (data.eventType) form.append('event_type', data.eventType);
  // Only a valid number goes over. An invalid one is refused before submit
  // (onPost), and a draft drops it rather than failing the whole save over a
  // field the officer can fix when they come back.
  const capacity = parseCapacityInput(data.capacity);
  if (typeof capacity === 'number') form.append('capacity', String(capacity));
  // LOOP-379. The server takes only one of the host org's own categories, so
  // it goes over only with the org it belongs to; switching the poster back
  // to "you" in step 1 leaves a stale id in context that must not be sent.
  if (data.poster?.kind === 'org' && data.pointCategoryId !== null) {
    form.append('point_category_id', String(data.pointCategoryId));
  }
  if (data.benefits.length > 0) {
    form.append('benefits', JSON.stringify(data.benefits));
  }
  if (data.interestTags.length > 0) {
    form.append('categories', JSON.stringify(data.interestTags));
  }

  await appendImageToForm(form, data);

  return form;
}
