// A suspended student asks for a person to look again (LOOP-402).

import NoteFormScreen from '@/app/components/NoteFormScreen';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { api } from '@/app/lib/api';
import { user as userKeys } from '@/app/lib/queryKeys';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import React from 'react';

export default function SuspensionReviewScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;

  const submit = useMutation({
    mutationFn: (note: string) =>
      api.post('/users/me/suspension-review', { token, body: { note } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: userKeys.me() });
      router.back();
    },
  });

  return (
    <NoteFormScreen
      title="Ask for a review"
      body="A moderator will read this and decide. You can ask once per suspension."
      placeholder="Why should this be changed?"
      required
      submitLabel="Send"
      pending={submit.isPending}
      error={submit.isError ? 'That couldn’t be sent. Try again in a moment.' : null}
      onSubmit={submit.mutate}
    />
  );
}
