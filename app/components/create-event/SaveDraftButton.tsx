// "Save as draft" for the create wizard (LOOP-365).
//
// Shown on Event details and on Review & post (LOOP-399; it followed the Post
// button off "When is it?") — the points an officer is most likely to stall
// on a room booking or a flyer — and posts the
// wizard's answers so far as a draft (POST /events/create with status=draft,
// LOOP-360). Drafts are org-only: the server refuses a personal one because
// the console's Drafts segment is the only place a draft is ever listed, and
// a personal draft would vanish. So the button is not drawn for a personal
// poster rather than drawn and refused.
//
// Not drawn for a series either (more than one occurrence). A draft keeps
// only the first date -- buildCreateEventForm skips the occurrences for a
// draft, since the server refuses a series draft -- and the reset() that
// follows a save would throw the rest of the series away. Review & post hid
// it for that reason, but Event details (reachable from Review by Back or
// Edit) still drew it, so a 12-date series could be saved as 1 (LOOP-398
// review). The check lives here so every caller gets it.
//
// Only the title is required, matching the server. On success it lands on the
// console's Drafts segment, so the officer sees the draft they just made
// instead of being dropped on Home with no sign it saved.

import { suspendedMessage } from '@/app/lib/moderationAlert';
import * as haptics from '@/app/lib/haptics';
import { buildCreateEventForm } from '@/app/components/create-event/createEventForm';
import { useCreateEvent } from '@/app/context/CreateEventContext';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { ApiError, api } from '@/app/lib/api';
import { org as orgKeys, user as userKeys } from '@/app/lib/queryKeys';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type Href, useRouter } from 'expo-router';
import React from 'react';
import { Alert, Pressable, Text } from 'react-native';

export default function SaveDraftButton({ disabled = false }: { disabled?: boolean }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data, reset, occurrences } = useCreateEvent();
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;
  const orgId = data.poster?.kind === 'org' ? data.poster.id : null;

  const save = useMutation({
    mutationFn: async () => {
      const form = await buildCreateEventForm(data, { draft: true });
      return api.postForm<{ event: unknown }>('/events/create', form, { token });
    },
    onSuccess: async () => {
      if (!orgId) return;
      // Drafts appear nowhere but the console, so only its keys move: the
      // Events tab counts and lists, and the Overview that reads them.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orgKeys.eventsAll(orgId) }),
        queryClient.invalidateQueries({ queryKey: orgKeys.mine() }),
        queryClient.invalidateQueries({ queryKey: userKeys.myEventsAll() }),
      ]);
      reset();
      // Opens the console in the ORGS tab, by naming the group. Create has no
      // stack of its own (see (home,explore,orgs,profile)/_layout.tsx), and a
      // bare /org/5 from here matches all four tabs' copies equally, so the
      // tab would be a guess. Orgs is where the console otherwise lives, and
      // Back from it lands on the Orgs list. It used to be a replace so Back
      // could not return to the stale form; in another tab it can't anyway,
      // and reset() above already cleared the wizard.
      // Cast: the generated route types spell group-qualified paths only as
      // `.../org/[id]/index`, and an /index URL is not what the console's
      // route matches at runtime. The string resolves like any /org/5 link.
      router.navigate(`/(tabs)/(orgs)/org/${orgId}?tab=events&segment=drafts` as Href);
    },
    onError: (error) => {
      const fields =
        error instanceof ApiError && error.body && typeof error.body === 'object'
          ? (error.body as { fields?: Record<string, string> }).fields
          : undefined;
      const first = fields ? Object.values(fields)[0] : null;
      Alert.alert(
        'Could not save draft',
        suspendedMessage(error) ?? first ?? 'Something went wrong. Please try again.',
      );
    },
  });

  if (!orgId || !token || occurrences.length > 1) return null;

  const blocked = disabled || save.isPending || !data.title.trim();

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: blocked }}
      disabled={blocked}
      onPress={() => {
        haptics.tap();
        save.mutate();
      }}
      // Drawn at the 44 floor (app/lib/sizing.ts) instead of 8pt padding + slop.
      className="mt-[16px] min-h-tap items-center justify-center"
    >
      <Text
        className={`font-roboto-medium text-[14px] ${
          blocked ? 'text-lhlSecondaryTextGrey' : 'text-lhlAccent'
        }`}
      >
        {save.isPending ? 'Saving draft…' : 'Save as draft'}
      </Text>
    </Pressable>
  );
}
