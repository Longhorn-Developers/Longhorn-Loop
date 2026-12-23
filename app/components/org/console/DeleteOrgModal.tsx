// "Delete organization": the foot of the console's Officers segment, admins only.
//
// The name has to be typed because this takes the whole team's work off the
// app at once, and because it sits right under "Leave Organization". The server
// checks the name too (DELETE /orgs/:orgId).
//
// The copy says "contact us" and not "undo": the org is only hidden, and we can
// bring it back, but there is no button for it.

import TextInputField from '@/app/components/inputs/TextInputField';
import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import { orgNameMatches } from '@/shared/orgDeletion';
import React, { useState } from 'react';
import { Text } from 'react-native';

export default function DeleteOrgModal({
  visible,
  orgName,
  deleting,
  error,
  onConfirm,
  onClose,
}: {
  visible: boolean;
  orgName: string;
  deleting: boolean;
  error: string | null;
  onConfirm: (typedName: string) => void;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState('');
  const close = () => {
    setTyped('');
    onClose();
  };

  return (
    <ProfileModal
      visible={visible}
      onDismiss={close}
      wide
      title="Delete organization?"
      body={`${orgName} will disappear for everyone, with its members, updates and files. Upcoming events are cancelled and people going are told. If this was a mistake, contact us and we can bring it back.`}
      actions={
        <>
          <ModalAction label="Cancel" variant="outline" onPress={close} />
          <ModalAction
            label={deleting ? 'Deleting…' : 'Delete'}
            variant="destructive"
            disabled={deleting || !orgNameMatches(typed, orgName)}
            onPress={() => onConfirm(typed)}
          />
        </>
      }
    >
      <Text className="font-roboto mb-[6px] text-[12px] text-lhlSecondaryTextGrey">
        Type the organization’s name to confirm.
      </Text>
      <TextInputField
        value={typed}
        onChangeText={setTyped}
        placeholder={orgName}
        height={44}
        borderRadius={8}
        accessibilityLabel="Organization name"
      />
      {error ? (
        <Text className="font-roboto mt-[6px] text-[12px] text-lhlDestructiveRed">{error}</Text>
      ) : null}
    </ProfileModal>
  );
}
