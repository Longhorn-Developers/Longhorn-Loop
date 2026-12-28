// The native date / time picker, pinned to Austin time (LOOP-398).
//
// The refreshed "When is it?" step says "Times are shown in Central Time
// (Austin, TX)" under every schedule, so the pickers have to mean it: a
// student setting up an event from a trip home in another zone would
// otherwise pick 6:00 PM on a wheel that silently meant 6:00 PM where they
// are standing. `timeZoneName` makes the native control show and return the
// Austin wall clock on both platforms; callers then read the Date back with
// shared/eventRecurrence's withAustinDate / withAustinTime, never with the
// device-zone getters.
//
// The presentation is DateTimeField's (LOOP-136), copied rather than shared
// because that field is device-local and edits existing events in the org
// console: iOS gets the inline / spinner picker in a card with Done, Android
// the system dialog, which closes itself.
//
// ONE DIFFERENCE: on iOS the answer is committed on Done, not on every wheel
// tick. DateTimeField can write through live because its value is a single
// field; here "Add a date" appends to a list, and live writes would add a
// date for every day tapped on the way to the one meant. Done commits what
// the picker shows (so accepting the default still saves it), and tapping
// outside the card cancels.

import { useElevation } from '@/app/lib/elevation';
import * as haptics from '@/app/lib/haptics';
import { EVENT_TIME_ZONE } from '@/shared/eventRecurrence';
import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import React, { useState } from 'react';
import { Modal, Platform, Pressable, Text } from 'react-native';

export interface AustinPickerProps {
  /** Null when closed. */
  mode: 'date' | 'time' | null;
  value: Date;
  minimumDate?: Date;
  onChange: (picked: Date) => void;
  onClose: () => void;
}

export default function AustinPicker(props: AustinPickerProps) {
  // Mounted per opening, so the iOS draft below starts from the current value.
  if (props.mode === null) return null;
  return <OpenPicker {...props} mode={props.mode} />;
}

function OpenPicker({
  mode,
  value,
  minimumDate,
  onChange,
  onClose,
}: AustinPickerProps & { mode: 'date' | 'time' }) {
  const [draft, setDraft] = useState(value);
  const elevation = useElevation();

  // Time wheels are not date-bounded: a floor there would make times before
  // the floor's clock time unpickable on a perfectly valid later day.
  const floor = mode === 'date' ? minimumDate : undefined;

  if (Platform.OS === 'android') {
    return (
      <DateTimePicker
        value={value}
        mode={mode}
        display="default"
        timeZoneName={EVENT_TIME_ZONE}
        minimumDate={floor}
        onChange={(event: DateTimePickerEvent, picked?: Date) => {
          // The dialog is gone either way; only "set" carries an answer.
          onClose();
          if (event.type === 'set' && picked) onChange(picked);
        }}
      />
    );
  }

  return (
    <Modal transparent animationType="fade" visible onRequestClose={onClose}>
      <Pressable
        accessible={false}
        onPress={onClose}
        className="flex-1 items-center justify-center bg-lhlScrim/40 px-[24px]"
      >
        <Pressable
          accessible={false}
          onPress={(e) => e.stopPropagation()}
          className="w-full rounded-[12px] border border-lhlBorderSoft bg-lhlSurface p-[12px]"
          style={elevation.floating}
        >
          <DateTimePicker
            value={draft}
            mode={mode}
            display={mode === 'date' ? 'inline' : 'spinner'}
            timeZoneName={EVENT_TIME_ZONE}
            minimumDate={floor}
            onChange={(_event: DateTimePickerEvent, picked?: Date) => {
              if (picked) setDraft(picked);
            }}
          />
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              haptics.select();
              onChange(draft);
              onClose();
            }}
            className="mt-[8px] h-[45px] items-center justify-center rounded-lg bg-lhlBurntOrange active:opacity-80"
          >
            <Text className="font-roboto-semibold text-[16px] text-white">Done</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
