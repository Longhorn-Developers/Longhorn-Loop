// The attendee's feedback questions (LOOP-375), shared by the member answer
// screen (app/(tabs)/(home,explore,orgs,profile)/event/[id]/feedback.tsx) and the officer's Preview on the
// Feedback Form screen, so what an officer previews is exactly what an
// attendee answers.
//
// There is no Figma frame for the member side; it is built from the console's
// own pieces (16-radius white cards, 16pt SemiBold labels, the 36pt button)
// so it reads as part of the same flow as the form the officer built.
//
// RATINGS are five numbered 44pt squares rather than stars. The app has no
// star glyph, and a number says "4 of 5" to a screen reader without the
// extra "star" vocabulary; the results card labels its bars 5..1 the same way.

import { ConsoleButton } from '@/app/components/org/console/ConsoleUi';
import { useElevation } from '@/app/lib/elevation';
import { useThemeColors } from '@/app/lib/themeColors';
import {
  FEEDBACK_RATING_MAX,
  FEEDBACK_RATING_MIN,
  MAX_FEEDBACK_TEXT_ANSWER,
  type FeedbackAnswer,
  type FeedbackQuestion,
} from '@/shared/eventFeedback';
import React from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

const RATINGS = Array.from(
  { length: FEEDBACK_RATING_MAX - FEEDBACK_RATING_MIN + 1 },
  (_, i) => FEEDBACK_RATING_MIN + i,
);

export type FeedbackAnswers = Record<string, FeedbackAnswer | undefined>;

export default function FeedbackQuestionsForm({
  questions,
  answers,
  onChange,
  readOnly = false,
}: {
  questions: FeedbackQuestion[];
  answers: FeedbackAnswers;
  onChange: (id: string, value: FeedbackAnswer | undefined) => void;
  /** The officer's Preview: drawn exactly, but nothing responds. */
  readOnly?: boolean;
}) {
  const elevation = useElevation();
  const colors = useThemeColors();
  return (
    <View className="gap-[12px]" pointerEvents={readOnly ? 'none' : 'auto'}>
      {questions.map((q) => {
        const value = answers[q.id];
        return (
          <View
            key={q.id}
            className="gap-[12px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface p-[16px]"
            style={elevation.card}
          >
            <Text className="font-roboto-semibold text-[16px] text-lhlInk">{q.label}</Text>
            {q.type === 'rating' ? (
              <View accessibilityRole="radiogroup" className="flex-row gap-[8px]">
                {RATINGS.map((n) => {
                  const selected = value === n;
                  return (
                    <Pressable
                      key={n}
                      accessibilityRole="radio"
                      accessibilityLabel={`${n} out of ${FEEDBACK_RATING_MAX}`}
                      accessibilityState={{ selected }}
                      // A second tap clears it: every question is optional.
                      onPress={() => onChange(q.id, selected ? undefined : n)}
                      className={`min-h-[44px] flex-1 items-center justify-center rounded-[8px] ${
                        selected ? 'bg-lhlBurntOrange' : 'border border-lhlDivider bg-lhlSurface'
                      }`}
                    >
                      <Text
                        className={`font-roboto-semibold text-[16px] ${
                          selected ? 'text-white' : 'text-lhlInk'
                        }`}
                      >
                        {n}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : q.type === 'yes_no' ? (
              <View className="flex-row gap-[8px]">
                <ConsoleButton
                  label="Yes"
                  variant={value === true ? 'primary' : 'outline'}
                  onPress={() => onChange(q.id, value === true ? undefined : true)}
                />
                <ConsoleButton
                  label="No"
                  variant={value === false ? 'primary' : 'outline'}
                  onPress={() => onChange(q.id, value === false ? undefined : false)}
                />
              </View>
            ) : (
              <TextInput
                value={typeof value === 'string' ? value : ''}
                onChangeText={(text) => onChange(q.id, text)}
                placeholder="Your answer (optional)"
                placeholderTextColor={colors.inkSecondary}
                multiline
                maxLength={MAX_FEEDBACK_TEXT_ANSWER}
                editable={!readOnly}
                accessibilityLabel={q.label}
                textAlignVertical="top"
                className="font-roboto min-h-[80px] rounded-[8px] border border-lhlPlaceholderGrey bg-lhlSurface p-[12px] text-[16px] text-lhlInk"
              />
            )}
          </View>
        );
      })}
    </View>
  );
}
