// Feedback Form, the officer side (LOOP-375; server LOOP-368).
//
// Figma: "Org Console · Feedback Forms" 10463:41851. Reached from a Past
// event's Feedback button, the Overview's Feedback quick action (the latest
// past event) and its "feedback not sent" Needs attention row.
//
// Layout, from the frame (20 sides, 24 between blocks):
//   back + "Feedback Form"                       29pt row
//   event title 20pt / "Ended 2 days ago · 27 attended" 14pt, 4 apart
//   Questions head (+ Add question pill), 12, a group of 50pt checkbox rows
//   Send automatically card (65pt row, 48x28 toggle)
//   Preview | Send to N                          45pt buttons, 8 apart
//   Responses head ("11 of 27"), 12, rating card (score + 5..1 bars), 12,
//   a group of anonymous text answers
//
// Calls that are not obvious from the markup:
//
// 1. EVERY EDIT SAVES. A checkbox, the auto-send toggle and a new question
//    each PUT the whole form at once, optimistically. There is no Save
//    button in the frame, and the first PUT is also what makes the form
//    "saved" -- the cron never auto-sends an unsaved form (migration 0031),
//    so an officer who only flips the toggle has still opted in.
//
// 2. N IS CHECK-INS, not RSVPs: the form goes to event_attendance rows, so
//    the count comes from GET /events/:id/attendance (counts.checked_in),
//    the same query and cache entry the Live Check-in screen polls. Once
//    sent, recipient_count is the number that matters and the button says
//    "Sent to N" disabled -- a form is sent once.
//
// 3. ANONYMOUS. Results carry no user ids and text answers arrive shuffled
//    (the route orders them randomly). The frame's caption "Anonymous · 5
//    stars" reads `quotes[].rating`, the headline rating from the same
//    response -- still no id or timestamp, so nothing ties a quote to a
//    person. A quote whose response gave no rating, or an older Worker
//    without `quotes`, names the question instead.

import FeedbackQuestionsForm from '@/app/components/event/FeedbackQuestionsForm';
import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import {
  ConsoleBar,
  ConsoleButton,
  ConsoleCheckbox,
  ConsoleGroup,
  ConsoleScreenHeader,
  ConsoleSectionHead,
  ConsoleToggle,
  SegmentedControl,
} from '@/app/components/org/console/ConsoleUi';
import type { AttendanceResponse } from '@/app/components/org/console/checkin/checkinTypes';
import { editedAgo, parseServerDate } from '@/app/components/org/console/eventTiming';
import {
  describeDelay,
  type FeedbackFormResponse,
  type FeedbackResultsResponse,
} from '@/app/components/org/console/feedbackTypes';
import { describeError } from '@/app/components/org/console/OrgOfficersSection';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { ApiError, api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import { events as eventKeys, org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import {
  FEEDBACK_RATING_MAX,
  MAX_FEEDBACK_LABEL,
  MAX_FEEDBACK_QUESTIONS,
  type FeedbackQuestion,
  type FeedbackQuestionType,
} from '@/shared/eventFeedback';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  Text,
  TextInput,
  View,
  Pressable,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const TYPE_LABEL: Record<FeedbackQuestionType, string> = {
  rating: 'Rating 1 to 5',
  text: 'Short answer',
  yes_no: 'Yes / No',
};

/** The frame's row copy: "Overall rating (1 to 5)" for a rating question. */
function questionRowLabel(q: FeedbackQuestion): string {
  return q.type === 'rating' ? `${q.label} (1 to ${FEEDBACK_RATING_MAX})` : q.label;
}

const SEND_ERRORS: Record<string, string> = {
  EVENT_NOT_STARTED: 'You can send it once the event has started.',
  NO_ATTENDEES: 'Nobody has checked in yet, so there is no one to send it to.',
  ALREADY_SENT: 'This form has already been sent.',
  EVENT_CANCELLED: 'This event was cancelled.',
};

export default function FeedbackFormScreen() {
  const elevation = useElevation();
  const colors = useThemeColors();
  const tabBarOverlap = useTabBarOverlap();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ id: string; eventId: string }>();
  const orgId = Number(params.id);
  const eventId = Number(params.eventId);
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;
  const enabled = !!token && Number.isFinite(eventId);

  const [previewOpen, setPreviewOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newType, setNewType] = useState<FeedbackQuestionType>('text');
  const [error, setError] = useState<string | null>(null);

  const formQuery = useQuery({
    queryKey: eventKeys.feedbackForm(eventId),
    queryFn: () => api.get<FeedbackFormResponse>(`/events/${eventId}/feedback-form`, { token }),
    enabled,
  });
  const results = useQuery({
    queryKey: eventKeys.feedbackResults(eventId),
    queryFn: () =>
      api.get<FeedbackResultsResponse>(`/events/${eventId}/feedback/results`, { token }),
    enabled,
  });
  // Note 2.
  const attendance = useQuery({
    queryKey: eventKeys.attendance(eventId),
    queryFn: () => api.get<AttendanceResponse>(`/events/${eventId}/attendance`, { token }),
    enabled,
  });

  const form = formQuery.data?.form;

  // Note 1: optimistic PUT of the whole form.
  const save = useMutation({
    mutationFn: (body: {
      questions?: FeedbackQuestion[] | Omit<FeedbackQuestion, 'id'>[];
      auto_send?: boolean;
    }) => api.put<FeedbackFormResponse>(`/events/${eventId}/feedback-form`, { token, body }),
    onMutate: async (body) => {
      setError(null);
      await queryClient.cancelQueries({ queryKey: eventKeys.feedbackForm(eventId) });
      const previous = queryClient.getQueryData<FeedbackFormResponse>(
        eventKeys.feedbackForm(eventId),
      );
      // A new question has no id until the server assigns one, so only the
      // toggle-style edits are applied ahead of the response.
      if (previous && (body.auto_send !== undefined || body.questions?.every((q) => 'id' in q))) {
        queryClient.setQueryData<FeedbackFormResponse>(eventKeys.feedbackForm(eventId), {
          ...previous,
          form: {
            ...previous.form,
            ...(body.auto_send !== undefined ? { auto_send: body.auto_send } : {}),
            ...(body.questions ? { questions: body.questions as FeedbackQuestion[] } : {}),
          },
        });
      }
      return { previous };
    },
    onSuccess: (res) => {
      queryClient.setQueryData(eventKeys.feedbackForm(eventId), res);
      queryClient.invalidateQueries({ queryKey: orgKeys.overview(orgId) });
    },
    onError: (err, _body, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(eventKeys.feedbackForm(eventId), ctx.previous);
      const body = err instanceof ApiError ? (err.body as Record<string, unknown> | null) : null;
      const fields = body?.fields as Record<string, string> | undefined;
      setError(fields ? Object.values(fields)[0] : describeError(err, 'Could not save the form.'));
    },
  });

  const send = useMutation({
    mutationFn: () =>
      api.post<{ sent: boolean; recipients: number; sent_at: string }>(
        `/events/${eventId}/feedback/send`,
        { token },
      ),
    onMutate: () => setError(null),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: eventKeys.feedbackForm(eventId) });
      queryClient.invalidateQueries({ queryKey: eventKeys.feedbackResults(eventId) });
      queryClient.invalidateQueries({ queryKey: orgKeys.overview(orgId) });
    },
    onError: (err) => {
      const code = err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null;
      setError((code && SEND_ERRORS[code]) ?? describeError(err, 'Could not send the form.'));
    },
  });

  const toggleQuestion = (id: string) => {
    if (!form) return;
    const next = form.questions.map((q) => (q.id === id ? { ...q, enabled: !q.enabled } : q));
    // The server refuses a form with nothing enabled; say so here instead.
    if (!next.some((q) => q.enabled)) {
      setError('Keep at least one question.');
      return;
    }
    save.mutate({ questions: next });
  };

  const addQuestion = () => {
    if (!form || !newLabel.trim()) return;
    save.mutate(
      {
        questions: [
          ...form.questions,
          { type: newType, label: newLabel.trim(), enabled: true } as FeedbackQuestion,
        ],
      },
      {
        onSuccess: () => {
          setAdding(false);
          setNewLabel('');
          setNewType('text');
        },
      },
    );
  };

  const event = attendance.data?.event;
  const attended = attendance.data?.counts.checked_in;
  const ended = parseServerDate(event?.end_datetime ?? event?.start_datetime);
  const now = new Date();
  const eventLine = [
    ended
      ? ended.getTime() <= now.getTime()
        ? `Ended ${editedAgo(ended, now)}`
        : `Ends ${ended.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
      : null,
    attended !== undefined ? `${attended} attended` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const sent = !!form?.sent_at;
  const recipients = form?.recipient_count ?? attended ?? 0;
  const res = results.data;
  const totalRatings = res
    ? Object.values(res.distribution).reduce((sum, n) => sum + Number(n), 0)
    : 0;
  const questionLabel = new Map((res?.questions ?? []).map((q) => [q.id, q.label]));
  const comments = res?.quotes
    ? res.quotes.map((quote) => ({
        text: quote.text,
        label:
          quote.rating !== null
            ? `${quote.rating} star${quote.rating === 1 ? '' : 's'}`
            : (questionLabel.get(quote.question_id) ?? 'Comment'),
      }))
    : (res?.questions ?? []).flatMap((q) =>
        q.type === 'text' ? (q.answers ?? []).map((text) => ({ text, label: q.label })) : [],
      );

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
        <ConsoleScreenHeader title="Feedback Form" />

        {/* Event 10463:41858 */}
        {event ? (
          <View className="gap-[4px]">
            <Text
              accessibilityRole="header"
              className="font-roboto-semibold text-[20px] text-lhlInk"
            >
              {event.title}
            </Text>
            {eventLine ? (
              <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">{eventLine}</Text>
            ) : null}
          </View>
        ) : null}

        {!form ? (
          formQuery.isError ? (
            <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
              {describeError(formQuery.error, 'Couldn’t load this form. Go back and try again.')}
            </Text>
          ) : (
            <ActivityIndicator color={colors.brand} />
          )
        ) : (
          <>
            {/* Questions 10463:41861 */}
            <View className="gap-[12px]">
              <ConsoleSectionHead
                title="Questions"
                action={
                  form.questions.length < MAX_FEEDBACK_QUESTIONS
                    ? { label: '+ Add question', onPress: () => setAdding(true) }
                    : undefined
                }
              />
              <ConsoleGroup>
                {form.questions.map((q) => (
                  <Pressable
                    key={q.id}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: q.enabled }}
                    accessibilityLabel={questionRowLabel(q)}
                    onPress={() => toggleQuestion(q.id)}
                    className="min-h-[50px] flex-row items-center gap-[12px] px-[16px]"
                  >
                    <ConsoleCheckbox checked={q.enabled} />
                    <Text numberOfLines={1} className="font-roboto flex-1 text-[16px] text-lhlInk">
                      {questionRowLabel(q)}
                    </Text>
                  </Pressable>
                ))}
              </ConsoleGroup>
            </View>

            {/* Send automatically 10463:41885 */}
            <ConsoleGroup>
              <View className="flex-row items-center gap-[12px] px-[16px] py-[14px]">
                <View className="flex-1 gap-[2px]">
                  <Text className="font-roboto-semibold text-[16px] text-lhlInk">
                    Send automatically
                  </Text>
                  <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
                    {sent
                      ? `Sent ${editedAgo(parseServerDate(form.sent_at) ?? now, now)}`
                      : `${describeDelay(form.send_after_minutes)} after the event ends`}
                  </Text>
                </View>
                <ConsoleToggle
                  value={form.auto_send}
                  disabled={sent}
                  onChange={(value) => save.mutate({ auto_send: value })}
                  accessibilityLabel="Send automatically"
                />
              </View>
            </ConsoleGroup>

            {/* Buttons 10463:41892 */}
            <View className="gap-[8px]">
              <View className="flex-row gap-[8px]">
                <ConsoleButton label="Preview" size="large" onPress={() => setPreviewOpen(true)} />
                <ConsoleButton
                  label={
                    send.isPending
                      ? 'Sending…'
                      : sent
                        ? `Sent to ${recipients}`
                        : `Send to ${recipients}`
                  }
                  variant="primary"
                  size="large"
                  disabled={sent || send.isPending || recipients === 0}
                  onPress={() => send.mutate()}
                />
              </View>
              {error ? (
                <Text className="font-roboto text-center text-[14px] text-lhlDestructiveRed">
                  {error}
                </Text>
              ) : null}
            </View>

            {/* Responses 10463:41895 */}
            <View className="gap-[12px]">
              <ConsoleSectionHead
                title="Responses"
                caption={
                  res
                    ? sent
                      ? `${res.response_count} of ${res.recipient_count ?? recipients}`
                      : 'Not sent yet'
                    : undefined
                }
              />
              {res && res.response_count > 0 ? (
                <>
                  {res.average_rating !== null ? (
                    <View
                      className="flex-row items-center gap-[20px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface p-[16px]"
                      style={elevation.card}
                    >
                      <View className="items-center">
                        <Text className="font-roboto-semibold text-[32px] leading-[38px] text-lhlAccent">
                          {res.average_rating.toFixed(1)}
                        </Text>
                        <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
                          out of {FEEDBACK_RATING_MAX}
                        </Text>
                      </View>
                      <View className="flex-1 gap-[8px]">
                        {[5, 4, 3, 2, 1].map((n) => (
                          <View key={n} className="h-[16px] flex-row items-center gap-[8px]">
                            <Text className="font-roboto w-[8px] text-[14px] text-lhlSecondaryTextGrey">
                              {n}
                            </Text>
                            <ConsoleBar
                              ratio={
                                totalRatings
                                  ? Number(res.distribution[String(n)] ?? 0) / totalRatings
                                  : 0
                              }
                            />
                          </View>
                        ))}
                      </View>
                    </View>
                  ) : null}
                  {comments.length > 0 ? (
                    <ConsoleGroup>
                      {comments.map((c, i) => (
                        <View key={i} className="gap-[4px] px-[16px] py-[14px]">
                          <Text className="font-roboto text-[16px] text-lhlInk">“{c.text}”</Text>
                          <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
                            Anonymous · {c.label}
                          </Text>
                        </View>
                      ))}
                    </ConsoleGroup>
                  ) : null}
                </>
              ) : (
                <View
                  className="items-center rounded-[16px] border border-lhlBorderSoft bg-lhlSurface px-[16px] py-[24px]"
                  style={elevation.card}
                >
                  <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
                    {sent
                      ? 'No responses yet. Answers show up here as they come in, without names.'
                      : 'Once the form goes out, answers show up here without names.'}
                  </Text>
                </View>
              )}
            </View>
          </>
        )}
      </ScrollView>

      {/* Add question */}
      <ProfileModal
        visible={adding}
        onDismiss={() => !save.isPending && setAdding(false)}
        title="Add a question"
        actions={
          <>
            <ModalAction
              label="Cancel"
              variant="outline"
              disabled={save.isPending}
              onPress={() => setAdding(false)}
            />
            <ModalAction
              label={save.isPending ? 'Adding…' : 'Add'}
              variant="brand"
              disabled={save.isPending || !newLabel.trim()}
              onPress={addQuestion}
            />
          </>
        }
      >
        <View className="w-full gap-[12px]">
          <TextInput
            value={newLabel}
            onChangeText={setNewLabel}
            placeholder="What would you like to ask?"
            placeholderTextColor={colors.inkSecondary}
            maxLength={MAX_FEEDBACK_LABEL}
            accessibilityLabel="Question"
            className="font-roboto rounded-[8px] border border-lhlPlaceholderGrey bg-lhlSurface p-[12px] text-[16px] text-lhlInk"
          />
          <SegmentedControl<FeedbackQuestionType>
            value={newType}
            onChange={setNewType}
            segments={(['text', 'rating', 'yes_no'] as const).map((key) => ({
              key,
              label: TYPE_LABEL[key],
            }))}
          />
        </View>
      </ProfileModal>

      {/* Preview: the attendee's screen, drawn read-only. */}
      <Modal
        visible={previewOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setPreviewOpen(false)}
      >
        <SafeAreaView className="flex-1 bg-lhlBackgroundColor">
          <ScrollView
            contentContainerStyle={{
              gap: 24,
              paddingHorizontal: 20,
              paddingTop: 16,
              paddingBottom: 40,
            }}
          >
            <ConsoleScreenHeader title="Preview" onBack={() => setPreviewOpen(false)} />
            <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
              What attendees see. Answers are anonymous to officers.
            </Text>
            <FeedbackQuestionsForm
              questions={(form?.questions ?? []).filter((q) => q.enabled)}
              answers={{}}
              onChange={() => {}}
              readOnly
            />
          </ScrollView>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}
