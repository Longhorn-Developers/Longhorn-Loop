// The report form: reasons, a required description, and Submit. Used for
// events (event/[id]/report) and for people, orgs and org posts
// (report/[type]/[id]). Each screen owns its request and what happens next.
//
// Layout follows Figma (Report frame): off-white background, title, reason
// checkboxes (multi-select), required description, and a submit button that
// turns orange once both fields are valid.

import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import { ROW_MIN_HEIGHT } from '@/app/lib/sizing';
import type { ThemeColors } from '@/app/lib/themeColors';
import { useThemeColors } from '@/app/lib/themeColors';
import { MAX_REPORT_DESCRIPTION } from '@/shared/reports';
import { useRouter } from 'expo-router';
import React, { useMemo, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

export interface ReportInput {
  reasons: string[];
  description: string;
}

export interface ReportFormProps {
  title: string;
  reasons: readonly { code: string; label: string }[];
  submitting: boolean;
  /** The request failed. Shown until the next edit or submit. */
  failed: boolean;
  onSubmit: (input: ReportInput) => void;
}

export default function ReportForm({
  title,
  reasons,
  submitting,
  failed,
  onSubmit,
}: ReportFormProps) {
  const colors = useThemeColors();
  const tabBarOverlap = useTabBarOverlap();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();

  const [selectedReasons, setSelectedReasons] = useState<Set<string>>(new Set());
  const [description, setDescription] = useState('');
  const [missing, setMissing] = useState(false);

  const isValid = selectedReasons.size > 0 && description.trim().length > 0;
  // A failed request used to show "fill out all of the required fields" too,
  // which sent people looking for a mistake they hadn't made.
  const error = missing
    ? 'Please fill out all of the required fields.'
    : failed && !submitting
      ? 'We couldn’t send your report. Please try again.'
      : null;

  const toggleReason = (code: string) => {
    setMissing(false);
    setSelectedReasons((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  };

  const handleSubmit = () => {
    if (!isValid) {
      setMissing(true);
      return;
    }
    onSubmit({ reasons: Array.from(selectedReasons), description: description.trim() });
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top']}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        {/* Back */}
        <View style={{ paddingHorizontal: 24, paddingTop: 8 }}>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Go back"
            onPress={() => router.back()}
            hitSlop={16}
          >
            <ArrowLeftIcon width={24} height={24} color={colors.ink} />
          </TouchableOpacity>
        </View>

        <ScrollView
          // Clear of the floating tab bar: this screen is pushed inside a tab now.
          contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 120 + tabBarOverlap }}
          keyboardShouldPersistTaps="handled"
        >
          {/* Title */}
          <Text accessibilityRole="header" style={styles.title}>
            {title}
          </Text>

          {error && (
            <View style={styles.errorBanner}>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          )}

          {/* Reason checkboxes. Each row is a 48pt list row (ROW_MIN_HEIGHT,
              app/lib/sizing.ts) with no gap between: the rows were only as tall
              as their label (~19) with 16 of dead space between them. marginTop
              16 -> 2 keeps the first label where it was. */}
          <View style={{ marginTop: 2 }}>
            {reasons.map((r) => {
              const checked = selectedReasons.has(r.code);
              return (
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked }}
                  key={r.code}
                  onPress={() => toggleReason(r.code)}
                  style={styles.checkboxRow}
                >
                  <View style={[styles.checkbox, checked && styles.checkboxChecked]}>
                    {checked && <Text style={styles.checkboxMark}>✓</Text>}
                  </View>
                  <Text
                    style={[
                      styles.reasonLabel,
                      checked && { color: colors.accent, fontWeight: '600' as const },
                    ]}
                  >
                    {r.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* Tell us more */}
          <Text accessibilityRole="header" style={[styles.title, { marginTop: 32 }]}>
            Tell us more:
          </Text>

          <View style={styles.textareaWrapper}>
            <TextInput
              accessibilityLabel="Describe the problem"
              value={description}
              onChangeText={(t) => {
                setDescription(t);
                setMissing(false);
              }}
              maxLength={MAX_REPORT_DESCRIPTION}
              placeholder="Description (required)"
              placeholderTextColor={colors.inkSecondary}
              multiline
              textAlignVertical="top"
              style={styles.textarea}
            />
          </View>
        </ScrollView>

        {/* Submit */}
        <View style={styles.submitWrapper}>
          <Pressable
            accessibilityRole="button"
            onPress={handleSubmit}
            disabled={submitting}
            style={[
              styles.submitButton,
              isValid ? styles.submitButtonActive : styles.submitButtonDisabled,
            ]}
          >
            <Text
              style={[
                styles.submitText,
                isValid ? styles.submitTextActive : styles.submitTextDisabled,
              ]}
            >
              {submitting ? 'Submitting…' : 'Submit report'}
            </Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const makeStyles = (c: ThemeColors) => ({
  title: {
    fontSize: 24,
    fontWeight: '700' as const,
    color: c.ink,
    marginTop: 24,
  },
  errorBanner: {
    marginTop: 16,
    backgroundColor: c.destructiveSoft,
    borderColor: c.destructive,
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  errorText: {
    color: c.destructive,
    fontSize: 14,
    fontWeight: '500' as const,
  },
  checkboxRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 16,
    minHeight: ROW_MIN_HEIGHT,
  },
  checkbox: {
    width: 18,
    height: 18,
    borderRadius: 3,
    borderWidth: 1,
    borderColor: c.border,
    backgroundColor: c.surface,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  checkboxChecked: {
    backgroundColor: c.brand,
    borderColor: c.brand,
  },
  checkboxMark: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '700' as const,
    lineHeight: 14,
  },
  reasonLabel: {
    flex: 1,
    fontSize: 16,
    color: c.ink,
  },
  textareaWrapper: {
    marginTop: 16,
    height: 182,
    backgroundColor: c.surface,
    borderRadius: 8,
    borderColor: c.border,
    borderWidth: 1,
    padding: 12,
  },
  textarea: {
    flex: 1,
    fontSize: 16,
    color: c.ink,
  },
  submitWrapper: {
    paddingHorizontal: 20,
    paddingBottom: 24,
    paddingTop: 8,
    backgroundColor: c.background,
  },
  submitButton: {
    borderRadius: 8,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    paddingVertical: 14,
  },
  submitButtonDisabled: {
    backgroundColor: c.surface,
    borderWidth: 2,
    borderColor: c.border,
  },
  submitButtonActive: {
    backgroundColor: c.brand,
  },
  submitText: {
    fontSize: 20,
    fontWeight: '500' as const,
  },
  submitTextDisabled: {
    color: c.inkSecondary,
  },
  submitTextActive: {
    color: '#fff',
    fontWeight: '600' as const,
  },
});
