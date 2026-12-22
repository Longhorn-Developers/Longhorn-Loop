// The attendee's feedback screen (LOOP-375; server LOOP-368).
//
// Reached from the `event_feedback_request` notification and from the event
// page's "Share feedback" card, both of which only appear once the form has
// been sent to people who checked in. No Figma frame: see
// FeedbackQuestionsForm for how it is drawn.
//
// One submit. Every question is optional but at least one must be answered
// (shared/eventFeedback validateFeedbackAnswers), so Submit stays disabled
// until something is filled in. Blank text is "skipped", not an answer, and
// is left out of the body for the same reason the server ignores it.

import FeedbackQuestionsForm, {
  type FeedbackAnswers,
} from '@/app/components/event/FeedbackQuestionsForm';
import { ConsoleButton, ConsoleScreenHeader } from '@/app/components/org/console/ConsoleUi';
import type { AttendeeFeedbackResponse } from '@/app/components/org/console/feedbackTypes';
import { describeError } from '@/app/components/org/console/OrgOfficersSection';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { ApiError, api } from '@/app/lib/api';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import { events as eventKeys } from '@/app/lib/queryKeys';
import { useElevation } from '@/app/lib/elevation';
import { useThemeColors } from '@/app/lib/themeColors';
import type { FeedbackAnswer } from '@/shared/eventFeedback';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ActivityIndicator, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const ERRORS: Record<string, string> = {
  NOT_AN_ATTENDEE: 'Feedback is only open to people who checked in to this event.',
  FEEDBACK_NOT_OPEN: 'This feedback form isn’t open yet.',
  ALREADY_ANSWERED: 'You’ve already shared feedback for this event.',
};

function errorCode(err: unknown): string | null {
  return err instanceof ApiError ? ((err.body as { error?: string } | null)?.error ?? null) : null;
}

export default function EventFeedbackScreen() {
  const elevation = useElevation();
  const colors = useThemeColors();
  const tabBarOverlap = useTabBarOverlap();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { id } = useLocalSearchParams<{ id: string }>();
  const eventId = Number(id);
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;

  const [answers, setAnswers] = useState<FeedbackAnswers>({});
  const [error, setError] = useState<string | null>(null);

  const query = useQuery({
    queryKey: eventKeys.feedback(eventId),
    queryFn: () => api.get<AttendeeFeedbackResponse>(`/events/${eventId}/feedback`, { token }),
    enabled: !!token && Number.isFinite(eventId),
    retry: false,
  });

  const body: Record<string, FeedbackAnswer> = {};
  for (const [qid, value] of Object.entries(answers)) {
    if (value === undefined) continue;
    if (typeof value === 'string' && !value.trim()) continue;
    body[qid] = typeof value === 'string' ? value.trim() : value;
  }
  const hasAnswer = Object.keys(body).length > 0;

  const submit = useMutation({
    mutationFn: () => api.post(`/events/${eventId}/feedback`, { token, body: { answers: body } }),
    onMutate: () => setError(null),
    onSuccess: () => {
      queryClient.setQueryData<AttendeeFeedbackResponse>(eventKeys.feedback(eventId), (old) =>
        old ? { ...old, answered: true } : old,
      );
    },
    onError: (err) => {
      const code = errorCode(err);
      if (code === 'ALREADY_ANSWERED') {
        queryClient.invalidateQueries({ queryKey: eventKeys.feedback(eventId) });
      }
      const message = (err instanceof ApiError &&
        (err.body as { message?: string } | null)?.message) as string | undefined;
      setError(
        (code && ERRORS[code]) ?? message ?? describeError(err, 'Could not send. Try again.'),
      );
    },
  });

  const data = query.data;

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
      <ScrollView
        className="flex-1"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          gap: 24,
          paddingHorizontal: 20,
          paddingTop: 16,
          // Clear of the floating tab bar: this screen is pushed inside a tab now.
          paddingBottom: 40 + tabBarOverlap,
        }}
      >
        <ConsoleScreenHeader title="Share feedback" />

        {query.isLoading ? (
          <ActivityIndicator color={colors.brand} />
        ) : !data ? (
          <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
            {ERRORS[errorCode(query.error) ?? ''] ??
              describeError(query.error, 'Couldn’t load this form.')}
          </Text>
        ) : (
          <>
            <View className="gap-[4px]">
              <Text
                accessibilityRole="header"
                className="font-roboto-semibold text-[20px] text-lhlInk"
              >
                {data.event.title}
              </Text>
              <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
                {data.event.org ? `${data.event.org.name} · ` : ''}Anonymous to officers
              </Text>
            </View>

            {data.answered ? (
              <View
                className="items-center gap-[16px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface px-[16px] py-[24px]"
                style={elevation.card}
              >
                <View className="gap-[4px]">
                  <Text className="font-roboto-semibold text-center text-[16px] text-lhlInk">
                    Thanks for the feedback
                  </Text>
                  <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
                    The officers see your answers without your name.
                  </Text>
                </View>
                <View className="flex-row self-stretch">
                  <ConsoleButton label="Done" onPress={() => router.back()} />
                </View>
              </View>
            ) : !data.available ? (
              <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
                {ERRORS.FEEDBACK_NOT_OPEN}
              </Text>
            ) : (
              <>
                <FeedbackQuestionsForm
                  questions={data.questions}
                  answers={answers}
                  onChange={(qid, value) => setAnswers((prev) => ({ ...prev, [qid]: value }))}
                />
                <View className="gap-[8px]">
                  {error ? (
                    <Text className="font-roboto text-center text-[14px] text-lhlDestructiveRed">
                      {error}
                    </Text>
                  ) : null}
                  <View className="flex-row">
                    <ConsoleButton
                      label={submit.isPending ? 'Sending…' : 'Submit feedback'}
                      variant="primary"
                      size="large"
                      disabled={!hasAnswer || submit.isPending}
                      onPress={() => submit.mutate()}
                    />
                  </View>
                </View>
              </>
            )}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
