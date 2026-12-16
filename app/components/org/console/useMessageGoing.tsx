// "Message going" on the console's event cards (LOOP-361 / LOOP-365;
// composer LOOP-377).
//
// Opens the Post Update composer (app/(tabs)/(home,explore,orgs,profile)/org/[id]/post.tsx) with the event
// attached and the audience preset to Going. Before Post Update v2 (LOOP-372)
// nothing could reach only the people going, so this opened the event
// announcement modal, which also reached everyone who SAVED the event. An org
// post with audience 'going' goes to RSVP'd-going users only, which is what
// the label says; the officer can still widen it in the composer.

import { useRouter } from 'expo-router';

export function useMessageGoing(orgId: number) {
  const router = useRouter();
  return {
    open: (event: { id: number }) =>
      router.push(`/org/${orgId}/post?event=${event.id}&audience=going`),
  };
}
