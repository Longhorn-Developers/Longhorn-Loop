// One text box and a button: appeals and suspension reviews (LOOP-402).

import { ConsoleButton, ConsoleScreenHeader } from '@/app/components/org/console/ConsoleUi';
import { useThemeColors } from '@/app/lib/themeColors';
import { MAX_APPEAL_LENGTH } from '@/shared/moderation';
import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, TextInput } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

interface NoteFormScreenProps {
  title: string;
  body: string;
  placeholder: string;
  /** False when sending with an empty box is fine. */
  required: boolean;
  submitLabel: string;
  pending: boolean;
  error: string | null;
  onSubmit: (note: string) => void;
}

export default function NoteFormScreen(props: NoteFormScreenProps) {
  const colors = useThemeColors();
  const [note, setNote] = useState('');
  const canSend = !props.pending && (!props.required || note.trim().length > 0);

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
      <KeyboardAvoidingView
        className="flex-1"
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 40, gap: 16 }}
          keyboardShouldPersistTaps="handled"
        >
          <ConsoleScreenHeader title={props.title} />
          <Text className="font-roboto text-[14px] leading-[20px] text-lhlInk">{props.body}</Text>
          <TextInput
            accessibilityLabel={props.placeholder}
            value={note}
            onChangeText={setNote}
            placeholder={props.placeholder}
            placeholderTextColor={colors.inkSecondary}
            multiline
            maxLength={MAX_APPEAL_LENGTH}
            className="h-[160px] rounded-[10px] border border-lhlMutedBorder bg-lhlSurface p-[12px] font-roboto text-[14px] text-lhlInk"
            style={{ textAlignVertical: 'top' }}
          />
          {props.error ? (
            <Text
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
              className="font-roboto text-[14px] text-lhlDestructiveRed"
            >
              {props.error}
            </Text>
          ) : null}
          <ConsoleButton
            label={props.pending ? 'Sending…' : props.submitLabel}
            variant="primary"
            size="large"
            grow={false}
            disabled={!canSend}
            onPress={() => props.onSubmit(note.trim())}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
