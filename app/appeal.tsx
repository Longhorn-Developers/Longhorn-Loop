// Ask for another look at a post that was limited or hidden (LOOP-402).
//
//   /appeal?type=event&id=5
//   /appeal?type=update&id=9&orgId=2
//   /appeal?type=bio
//
// Answered while they wait: the larger AI model usually takes a few seconds.

import NoteFormScreen from '@/app/components/NoteFormScreen';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { ApiError, api } from '@/app/lib/api';
import { events as eventsKeys, feed as feedKeys, org, user } from '@/app/lib/queryKeys';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React from 'react';
import { Alert } from 'react-native';

type AppealResponse = { outcome: 'overturned' | 'upheld' | 'pending' };

const OUTCOMES: Record<AppealResponse['outcome'], [string, string]> = {
  overturned: ['Appeal accepted', 'You’re right, and it’s live now.'],
  upheld: [
    'The decision stands',
    'We looked at it again from scratch and came to the same answer. You can still edit it.',
  ],
  pending: ['Appeal sent', 'This is taking longer than usual. You’ll get a notification.'],
};

function describe(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.isNetworkError) return err.message;
    if (err.status === 409) return 'This decision can’t be appealed, or already has been.';
  }
  return 'That couldn’t be sent. Try again in a moment.';
}

export default function AppealScreen() {
  const { type, id, orgId } = useLocalSearchParams<{ type: string; id: string; orgId: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;

  const path =
    type === 'event'
      ? `/events/${id}/appeal`
      : type === 'update'
        ? `/orgs/${orgId}/posts/${id}/appeal`
        : '/users/me/appeal';

  const submit = useMutation({
    mutationFn: (explanation: string) =>
      api.post<AppealResponse>(path, { token, body: { explanation } }),
    onSuccess: ({ outcome }) => {
      queryClient.invalidateQueries({ queryKey: eventsKeys.all });
      queryClient.invalidateQueries({ queryKey: feedKeys.all });
      queryClient.invalidateQueries({ queryKey: user.all });
      if (orgId) queryClient.invalidateQueries({ queryKey: org.posts(orgId) });
      router.back();
      Alert.alert(...OUTCOMES[outcome]);
    },
  });

  return (
    <NoteFormScreen
      title="Appeal"
      body={
        'We’ll review it again from scratch. You can appeal each decision once. ' +
        'Moderators can read what you write here, but it doesn’t affect the automatic review.'
      }
      placeholder="Anything you want moderators to know (optional)"
      required={false}
      submitLabel="Send appeal"
      pending={submit.isPending}
      error={submit.isError ? describe(submit.error) : null}
      onSubmit={submit.mutate}
    />
  );
}
