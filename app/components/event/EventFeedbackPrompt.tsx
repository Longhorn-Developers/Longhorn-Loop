// The event page's "Share feedback" card (LOOP-375).
//
// Shown only when the host org has SENT its feedback form to the viewer and
// they have not answered: GET /events/:id/feedback answers 403
// NOT_AN_ATTENDEE to anyone who did not check in, and `available` stays
// false until the form goes out. Asked only once the event has started --
// before that no form can have been sent -- and never retried, because a 403
// is the common answer and simply means "no card".
//
// Same query key as the answer screen, so opening it from here is instant
// and submitting there (which flips `answered`) hides this card on return.

import { ConsoleButton } from '@/app/components/org/console/ConsoleUi';
import type { AttendeeFeedbackResponse } from '@/app/components/org/console/feedbackTypes';
import { api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { events as eventKeys } from '@/app/lib/queryKeys';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Text, View } from 'react-native';

export default function EventFeedbackPrompt({
  eventId,
  startDatetime,
  hasHostOrg,
  token,
}: {
  eventId: number;
  startDatetime: string | null | undefined;
  hasHostOrg: boolean;
  token: string | null;
}) {
  const elevation = useElevation();
  const router = useRouter();
  const start = startDatetime ? Date.parse(startDatetime) : NaN;
  // Read once per mount: the page is reopened far more often than it sits
  // open across an event's start.
  const [mountedAt] = useState(() => Date.now());
  const started = Number.isFinite(start) && start <= mountedAt;

  const query = useQuery({
    queryKey: eventKeys.feedback(eventId),
    queryFn: () => api.get<AttendeeFeedbackResponse>(`/events/${eventId}/feedback`, { token }),
    enabled: !!token && hasHostOrg && started && Number.isFinite(eventId),
    retry: false,
  });

  const data = query.data;
  if (!data?.available || data.answered) return null;

  return (
    <View
      className="mb-[16px] gap-[12px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface p-[16px]"
      style={elevation.card}
    >
      <View className="gap-[2px]">
        <Text className="font-roboto-semibold text-[16px] text-lhlInk">How was it?</Text>
        <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
          {data.event.org?.name ?? 'The organizers'} asked for quick, anonymous feedback.
        </Text>
      </View>
      <View className="flex-row">
        <ConsoleButton
          label="Share feedback"
          variant="primary"
          onPress={() => router.push(`/event/${eventId}/feedback`)}
        />
      </View>
    </View>
  );
}
