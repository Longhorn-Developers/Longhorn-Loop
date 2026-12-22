// "Unblock Todd?" -- the confirmation in front of DELETE /users/:id/block.
//
// The mirror of BlockButton's dialog in FollowControl.tsx, on the same
// ProfileModal shell, and shared by the two places that can unblock (Settings
// > Blocked accounts and the "You blocked …" profile state) so they can't
// drift into saying different things about what an unblock does.
//
// Confirmed rather than one-tap even though unblocking is the SAFE direction:
// it makes the caller visible again to someone they blocked for a reason, and
// a stray tap on a row of Unblock buttons is easy. The copy states the one
// consequence people get wrong -- the follows the block dropped are not
// restored (see DELETE /:userId/block in users.worker.ts).

import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import React from 'react';

export interface UnblockConfirmModalProps {
  visible: boolean;
  /** Full or first name; "this person" when empty. */
  displayName?: string;
  onConfirm: () => void;
  onDismiss: () => void;
}

export default function UnblockConfirmModal({
  visible,
  displayName,
  onConfirm,
  onDismiss,
}: UnblockConfirmModalProps) {
  const name = displayName?.trim() || 'this person';
  return (
    <ProfileModal
      visible={visible}
      title={`Unblock ${name}?`}
      body="You’ll be able to see each other’s profiles and events again. You won’t automatically follow each other again."
      onDismiss={onDismiss}
      actions={
        <>
          <ModalAction label="Cancel" variant="outline" onPress={onDismiss} />
          <ModalAction label="Unblock" variant="ink" onPress={onConfirm} />
        </>
      }
    />
  );
}
