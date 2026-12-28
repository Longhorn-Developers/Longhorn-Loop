// "Cancel" at the right of the create wizard's header row, on every step.
//
// Before this the only ways out were Back, one step at a time, or switching tabs,
// which keeps the half-filled event waiting. Cancel throws the event away and goes
// Home (Create is a tab, so there is no screen underneath to go back to). It asks
// first, but only when there is something to lose.

import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import { useCreateEvent } from '@/app/context/CreateEventContext';
import * as haptics from '@/app/lib/haptics';
import { type Href, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, Text } from 'react-native';

export default function CancelCreateButton({ disabled }: { disabled: boolean }) {
  const router = useRouter();
  const { hasProgress, reset } = useCreateEvent();
  const [asking, setAsking] = useState(false);

  const leave = () => {
    setAsking(false);
    reset();
    router.navigate('/(tabs)/(home)/home' as Href);
  };

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cancel creating this event"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => {
          haptics.tap();
          if (hasProgress) setAsking(true);
          else leave();
        }}
        // A 44 box (app/lib/sizing.ts) in the 38pt header row; the negative
        // margin keeps the row, and everything under it, where the Figma has it.
        className="-my-[3px] ml-auto shrink-0 min-h-tap justify-center pl-[16px]"
      >
        <Text className="font-roboto-medium text-[14px] text-lhlAccent">Cancel</Text>
      </Pressable>
      <ProfileModal
        visible={asking}
        title="Discard this event?"
        body="Everything you've entered so far will be lost."
        onDismiss={() => setAsking(false)}
        dismissOnBackdropPress
        actions={
          <>
            <ModalAction label="Keep editing" onPress={() => setAsking(false)} />
            <ModalAction label="Discard" variant="destructive" onPress={leave} />
          </>
        }
      />
    </>
  );
}
