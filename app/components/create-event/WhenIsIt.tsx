// Step 5 of 5, the last step of the create flow. The date/time field itself
// lives in DateTimeField.tsx so the Org Management console's edit overlay
// (LOOP-136) edits datetimes through the same control; this step keeps the
// wizard chrome and the Single Day / Date Range decision, which is create-only.
//
// PLACEHOLDER BODY (LOOP-397 -> LOOP-398). LOOP-397 moved timing out of Event
// details and made this the final step, which means it also has to post:
// Optional Extras, which used to carry Post, is gone (its flyer / RSVP / perks
// are under step 4's "More options"). So this keeps the old date inputs and
// gains capacity, the org points category, Preview and Post -- enough that an
// event can still be published end to end. LOOP-398 replaces the date UI with
// the Figma's "When (single event)" / "When (weekly series)" frames; the
// posting is in usePostEvent, so that rewrite only touches what is on screen.

import CreateStepHeader from '@/app/components/create-event/CreateStepHeader';
import SaveDraftButton from '@/app/components/create-event/SaveDraftButton';
import { FieldError } from '@/app/components/create-event/RequiredField';
import { usePostEvent } from '@/app/components/create-event/usePostEvent';
import { parseCapacityInput } from '@/app/components/org/EditEventOverlay';
import PointCategoryPicker from '@/app/components/org/points/PointCategoryPicker';
import { useCreateEvent } from '@/app/context/CreateEventContext';
import type { DateMode } from '@/app/context/CreateEventContext';
import DateTimeField from '@/app/components/create-event/DateTimeField';
import type { ThemeColors } from '@/app/lib/themeColors';
import { useThemeColors } from '@/app/lib/themeColors';
import { MAX_EVENT_CAPACITY } from '@/shared/eventStatus';
import React, { useState, useMemo } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

export default function WhenIsIt() {
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { data, update, setPreviewing } = useCreateEvent();
  const { post, isPending, token } = usePostEvent();

  const hasDate =
    data.startDatetime !== null && (data.dateMode === 'single' || data.endDatetime !== null);

  const setMode = (mode: DateMode) => {
    if (mode === data.dateMode) return;
    update({ dateMode: mode, ...(mode === 'single' ? { endDatetime: null } : {}) });
  };

  /**
   * Set by a Post press, never by selecting. Marking the step red before
   * anyone has tried to leave it is scolding them for not having started.
   */
  const [attempted, setAttempted] = useState(false);

  const onPost = () => {
    if (!hasDate) {
      setAttempted(true);
      return;
    }
    post();
  };

  // Opens EventPreview over the wizard. No validation gate: previewing an
  // unfinished draft is the point, and the preview fills gaps with the same
  // placeholders the real page would show.
  const onPreview = () => setPreviewing(true);

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <CreateStepHeader variant="refreshed" title="When is it?" />

          <View style={styles.spacer} />

          <FieldError
            show={attempted && !hasDate}
            message={
              data.dateMode === 'range' && data.startDatetime !== null
                ? 'Add an end date for a multi-day event.'
                : 'Set a start date and time.'
            }
          />

          <View style={styles.modeRow}>
            <ModeButton
              label="Single Day"
              active={data.dateMode === 'single'}
              onPress={() => setMode('single')}
            />
            <ModeButton
              label="Date Range"
              active={data.dateMode === 'range'}
              onPress={() => setMode('range')}
            />
          </View>

          {data.dateMode === 'single' ? (
            <DateTimeField
              label="Date"
              iso={data.startDatetime}
              onChange={(iso) => update({ startDatetime: iso })}
            />
          ) : (
            <>
              <DateTimeField
                label="Start"
                iso={data.startDatetime}
                onChange={(iso) => update({ startDatetime: iso })}
              />
              <DateTimeField
                label="End"
                iso={data.endDatetime}
                onChange={(iso) => update({ endDatetime: iso })}
                minimumIso={data.startDatetime}
                fallbackIso={data.startDatetime}
              />
            </>
          )}

          <View style={styles.field}>
            <Text style={styles.fieldLabel}>Capacity</Text>
            <TextInput
              value={data.capacity}
              onChangeText={(text) => update({ capacity: text })}
              placeholder="No limit"
              placeholderTextColor={colors.inkMuted}
              style={styles.input}
              keyboardType="number-pad"
              accessibilityLabel="Capacity"
            />
            {parseCapacityInput(data.capacity) === 'invalid' ? (
              <Text style={styles.capacityError}>
                Use a whole number from 1 to {MAX_EVENT_CAPACITY.toLocaleString()}.
              </Text>
            ) : null}
          </View>

          {/* Points category (LOOP-379): only when posting as an org whose
            points program is on; the picker renders nothing otherwise. */}
          {data.poster?.kind === 'org' ? (
            <View style={styles.field}>
              <PointCategoryPicker
                orgId={Number(data.poster.id)}
                token={token}
                value={data.pointCategoryId}
                onChange={(pointCategoryId) => update({ pointCategoryId })}
                label={<Text style={styles.fieldLabel}>Points category</Text>}
              />
            </View>
          ) : null}

          <View style={styles.buttonRow}>
            <TouchableOpacity
              accessibilityRole="button"
              onPress={onPreview}
              activeOpacity={isPending ? 1 : 0.85}
              disabled={isPending}
              style={[styles.actionButton, styles.previewButton]}
            >
              <Text style={styles.previewText}>Preview Event</Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              onPress={onPost}
              activeOpacity={isPending ? 1 : 0.85}
              // NOT disabled for a missing date: a disabled button cannot
              // explain itself. Only an in-flight post disables it.
              disabled={isPending}
              accessibilityState={{ disabled: isPending || !hasDate }}
              style={[
                styles.actionButton,
                styles.postButton,
                isPending && styles.actionButtonDisabled,
              ]}
            >
              {/* text-white on the brand fill, as PrimaryButton does: white
                sits on lhlBurntOrange in both themes. */}
              <Text className="font-roboto-semibold text-[14px] text-white">
                {isPending ? 'Posting...' : 'Post Event'}
              </Text>
            </TouchableOpacity>
          </View>
          {/* Not gated on a date: a draft is exactly the event that has no
            date yet. */}
          <SaveDraftButton disabled={isPending} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function ModeButton({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      activeOpacity={0.85}
      style={[styles.modeButton, active && styles.modeButtonActive]}
    >
      <Text style={[styles.modeText, active && styles.modeTextActive]}>{label}</Text>
    </TouchableOpacity>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: c.background,
    },
    scroll: {
      paddingHorizontal: 20,
      paddingTop: 8,
      paddingBottom: 40,
    },
    flex: {
      flex: 1,
    },
    // The refreshed header's 24pt rhythm (LOOP-397); LOOP-398 owns the rest.
    spacer: {
      height: 24,
    },
    modeRow: {
      flexDirection: 'row',
      gap: 12,
      marginBottom: 24,
    },
    modeButton: {
      flex: 1,
      paddingVertical: 14,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: c.brand,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.surface,
    },
    modeButtonActive: {
      backgroundColor: c.brand,
    },
    modeText: {
      fontSize: 14,
      fontWeight: '600',
      color: c.inkSecondary,
    },
    modeTextActive: {
      color: '#FFFFFF',
    },
    field: {
      marginBottom: 20,
    },
    fieldLabel: {
      fontSize: 16,
      fontWeight: '600',
      color: c.ink,
      marginBottom: 8,
    },
    input: {
      height: 45,
      backgroundColor: c.surface,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: c.border,
      paddingHorizontal: 13,
      paddingVertical: 0,
      includeFontPadding: false,
      textAlignVertical: 'center',
      fontSize: 16,
      color: c.ink,
    },
    capacityError: {
      marginTop: 6,
      fontSize: 12,
      color: c.destructive,
    },
    buttonRow: {
      flexDirection: 'row',
      gap: 12,
      marginTop: 12,
    },
    actionButton: {
      flex: 1,
      height: 45,
      borderRadius: 8,
      alignItems: 'center',
      justifyContent: 'center',
    },
    actionButtonDisabled: {
      opacity: 0.65,
    },
    previewButton: {
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
    },
    postButton: {
      backgroundColor: c.brand,
    },
    previewText: {
      fontSize: 14,
      fontWeight: '600',
      color: c.ink,
    },
  });
