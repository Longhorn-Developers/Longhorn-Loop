// Report event screen. Reached from "Report this event" on the event
// detail screen.
//
// Layout follows Figma (Report frame): off-white background, title,
// four reason checkboxes (multi-select), required description textarea,
// submit button that turns orange once both fields are valid.
//
// On submit:
//   - POST /events/:id/report with { reasons: string[], description: string }
//   - navigate to /event/[id]/report-success on success
//   - show inline red banner if validation fails

import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { api } from '@/app/lib/api';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import { hideEventForSession, removeEventEverywhere } from '@/app/lib/invalidateEvent';
import { ROW_MIN_HEIGHT } from '@/app/lib/sizing';
import type { ThemeColors } from '@/app/lib/themeColors';
import { useThemeColors } from '@/app/lib/themeColors';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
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

type ReasonCode = 'violent_harmful' | 'misinformation' | 'troll_spam' | 'other';

const REASONS: { code: ReasonCode; label: string }[] = [
  { code: 'violent_harmful', label: 'This event is violent / harmful' },
  { code: 'misinformation', label: 'This event contains misinformation' },
  { code: 'troll_spam', label: 'This event is a troll / spam' },
  { code: 'other', label: 'Concern not listed' },
];

export default function ReportEventScreen() {
  const colors = useThemeColors();
  const tabBarOverlap = useTabBarOverlap();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;
  const queryClient = useQueryClient();

  const [selectedReasons, setSelectedReasons] = useState<Set<ReasonCode>>(new Set());
  const [description, setDescription] = useState('');
  const [showError, setShowError] = useState(false);

  const isValid = selectedReasons.size > 0 && description.trim().length > 0;

  const toggleReason = (code: ReasonCode) => {
    setShowError(false);
    setSelectedReasons((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  };

  const submitReport = useMutation({
    mutationFn: () =>
      api.post(`/events/${id}/report`, {
        token,
        body: {
          reasons: Array.from(selectedReasons),
          description: description.trim(),
        },
      }),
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
    onError: (err) => {
      console.error('Report request failed:', err);
      setShowError(true);
    },
  });

  const submitting = submitReport.isPending;

  const handleSubmit = () => {
    if (!isValid || !token) {
      setShowError(true);
      return;
    }
    submitReport.mutate();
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
            Why are you reporting this event?
          </Text>

          {showError && (
            <View style={styles.errorBanner}>
              <Text style={styles.errorText}>Please fill out all of the required fields.</Text>
            </View>
          )}

          {/* Reason checkboxes. Each row is a 48pt list row (ROW_MIN_HEIGHT,
              app/lib/sizing.ts) with no gap between: the rows were only as tall
              as their label (~19) with 16 of dead space between them. marginTop
              16 -> 2 keeps the first label where it was. */}
          <View style={{ marginTop: 2 }}>
            {REASONS.map((r) => {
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
                setShowError(false);
              }}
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
