// Report event screen. Reached from "Report this event" on the event
// detail screen. The form itself is components/ReportForm.
//
// On submit:
//   - POST /events/:id/report with { reasons: string[], description: string }
//   - navigate to /event/[id]/report-success on success

import ReportForm, { type ReportInput } from '@/app/components/ReportForm';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { api } from '@/app/lib/api';
import { hideEventForSession, removeEventEverywhere } from '@/app/lib/invalidateEvent';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React from 'react';

const REASONS = [
  { code: 'violent_harmful', label: 'This event is violent / harmful' },
  { code: 'misinformation', label: 'This event contains misinformation' },
  { code: 'troll_spam', label: 'This event is a troll / spam' },
  { code: 'other', label: 'Concern not listed' },
] as const;

export default function ReportEventScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;
  const queryClient = useQueryClient();

  const submitReport = useMutation({
    mutationFn: (input: ReportInput) => api.post(`/events/${id}/report`, { token, body: input }),
    onSuccess: () => {
      // The server hides an event from the user who reported it -- the feeds
      // filter event_reports by user and GET /events/:id 404s -- but this
      // only invalidated events.lists(), which Home and Explore stopped
      // reading when they moved to /feed/*, so the reported card sat in Home,
      // Explore and Saved until the cache happened to go stale, and tapping it
      // opened a 404. removeEventEverywhere prunes it from every cached list
      // now and refetches them. hideEventForSession covers Profile's Saved /
      // Going tabs, whose endpoint doesn't filter reports (see invalidateEvent.ts).
      hideEventForSession(id);
      removeEventEverywhere(queryClient, id);
      router.replace(`/event/${id}/report-success`);
    },
    onError: (err) => console.error('Report request failed:', err),
  });

  return (
    <ReportForm
      title="Why are you reporting this event?"
      reasons={REASONS}
      submitting={submitReport.isPending}
      failed={submitReport.isError}
      onSubmit={(input) => submitReport.mutate(input)}
    />
  );
}
