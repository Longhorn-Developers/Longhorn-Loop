// "Scan a member" (LOOP-363/366): the officer scans a member's personal pass
// (app/checkin/pass.tsx) from Live Check-in and checks them in.
//
// Server: POST /events/:id/checkin/scan-member { pass }. The pass is an opaque
// server-signed `loop-pass:...` string; this screen never interprets it beyond
// the prefix check, and the Worker decides whether it is genuine, unexpired,
// and whether the event's window is open.
//
// Calls that are not obvious:
//
// 1. A MODAL, NOT A ROUTE. The member scanner (app/checkin/scan.tsx) is a
//    root-stack screen because it hands off with router.replace; this one
//    doesn't hand off anywhere -- the officer scans a line of people and
//    stays on Live Check-in, whose roster refreshes behind the modal. Same
//    expo-camera CameraView and permission flow as that scanner.
//
// 2. SCAN, SHOW, THEN "SCAN NEXT". onBarcodeScanned fires every frame; a ref
//    latches on the first pass so one person is submitted once. The result
//    (name, major · class year, checked in / already in) stays up until the
//    officer taps Scan next, so they can match the face in front of them
//    before the camera goes live again. A refused pass (expired, wrong code)
//    shows why and also waits for Scan next.
//
// 3. The door QR (longhornloop://checkin/...) is recognised and explained:
//    it is the most likely wrong code to be pointed at this camera, since the
//    officer's own overlay shows it.
//
// 4. THE FACE, NOT JUST THE NAME. A pass isn't bound to an event and lives two
//    minutes, so a member who isn't here could screen-share or text a fresh
//    one to a friend at the door. The officer's check against that relay is
//    the photo: the result shows the scanned account's profile photo (or
//    their Bevo) large, through the same AvatarDisplay precedence every
//    profile uses, with "Check this is them" under it. Initials are only the
//    fallback for someone who has set neither.
//
// 5. "SCAN NEXT" WON'T RE-READ THE LAST PHONE. The camera remounts at once,
//    and the officer is usually still pointing at the member they just
//    scanned -- whose pass would be submitted again in the first frame and
//    come back "Already checked in", reading as if the NEXT person was. The
//    last submitted pass is ignored for SAME_PASS_COOLDOWN_MS after Scan next
//    (or until a different code is seen), with a hint to move on.

import ModalDialogFrame from '@/app/components/modals/ModalDialogFrame';
import { ConsoleButton, InitialsAvatar } from '@/app/components/org/console/ConsoleUi';
import { personLine, type RosterUser } from '@/app/components/org/console/checkin/checkinTypes';
import {
  AvatarDisplay,
  type AvatarFields,
  hasAvatar,
} from '@/app/components/profile/AvatarDisplay';
import { ApiError, api } from '@/app/lib/api';
import { useThemeColors } from '@/app/lib/themeColors';
import { CHECKIN_DEEP_LINK_PREFIX, MEMBER_PASS_PREFIX } from '@/shared/checkin';
import { useMutation } from '@tanstack/react-query';
import { type BarcodeScanningResult, CameraView, useCameraPermissions } from 'expo-camera';
import React, { useRef, useState } from 'react';
import { ActivityIndicator, Linking, Modal, Text, View } from 'react-native';

const CAMERA_SIZE = 240;
/** Big enough to compare against the face in front of the officer (note 4). */
const FACE_SIZE = 96;
/** Note 5. */
const SAME_PASS_COOLDOWN_MS = 5_000;

/** POST /events/:id/checkin/scan-member. */
interface ScanMemberResponse {
  // presentUser also returns the avatar fields; the face check needs them.
  user: RosterUser & AvatarFields;
  already_checked_in: boolean;
  points_awarded: number;
}

/** The server's refusal codes in officer words. */
function describeScanError(err: unknown): string {
  const code = err instanceof ApiError ? (err.body as { error?: string } | null)?.error : undefined;
  switch (code) {
    case 'PASS_EXPIRED':
      return 'That pass has expired. Ask them to reopen My check-in pass.';
    case 'INVALID_PASS':
      return 'That isn’t a valid Loop pass.';
    case 'CHECKIN_NOT_OPEN':
      return 'Check-in hasn’t opened yet. Use Check in on the roster to add them by hand.';
    case 'CHECKIN_CLOSED':
      return 'Check-in has closed. Use Check in on the roster to add them by hand.';
    case 'USER_NOT_FOUND':
      return 'That account no longer exists.';
    case 'EVENT_CANCELLED':
      return 'This event was cancelled.';
    case 'NOT_A_MEMBER':
      return 'Only this organization’s officers can scan members in.';
    default:
      return err instanceof ApiError && err.isNetworkError
        ? 'Couldn’t reach Loop. Check your connection.'
        : 'Couldn’t check them in. Try again.';
  }
}

export default function ScanMemberModal({
  visible,
  eventId,
  token,
  onCheckedIn,
  onClose,
}: {
  visible: boolean;
  eventId: number;
  token: string | null;
  /** A scan wrote (or confirmed) a check-in: refresh the roster. */
  onCheckedIn: () => void;
  onClose: () => void;
}) {
  const colors = useThemeColors();
  const [permission, requestPermission] = useCameraPermissions();
  const latched = useRef(false);
  // Note 5: the last pass submitted, and until when a re-read of it is ignored.
  const lastPass = useRef<{ pass: string; ignoreUntil: number } | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  const scan = useMutation({
    mutationFn: (pass: string) =>
      api.post<ScanMemberResponse>(`/events/${eventId}/checkin/scan-member`, {
        token,
        body: { pass },
      }),
    onSuccess: () => onCheckedIn(),
  });

  // Note 2.
  const scanNext = () => {
    if (lastPass.current) lastPass.current.ignoreUntil = Date.now() + SAME_PASS_COOLDOWN_MS;
    scan.reset();
    setHint(null);
    latched.current = false;
  };

  const close = () => {
    scanNext();
    // Reopening later is a fresh line; don't carry the cooldown over.
    lastPass.current = null;
    onClose();
  };

  const onScanned = ({ data }: BarcodeScanningResult) => {
    if (latched.current) return;
    if (!data.startsWith(MEMBER_PASS_PREFIX)) {
      // Note 3.
      setHint(
        data.startsWith(CHECKIN_DEEP_LINK_PREFIX)
          ? 'That’s the door code. Scan the pass on the member’s phone.'
          : 'That isn’t a Loop pass. Ask them to open My check-in pass.',
      );
      return;
    }
    // Note 5.
    const last = lastPass.current;
    if (last && last.pass === data && Date.now() < last.ignoreUntil) {
      setHint('Same pass as last time. Point at the next member’s phone.');
      return;
    }
    latched.current = true;
    lastPass.current = { pass: data, ignoreUntil: 0 };
    setHint(null);
    scan.mutate(data);
  };

  const result = scan.data;
  const showingResult = scan.isPending || scan.isSuccess || scan.isError;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={close}
    >
      {/* An outside tap is the same as Done, except while a scan is going
          through: closing then would hide whether the member got checked in. */}
      <ModalDialogFrame
        label="Scan a member"
        onBackdropPress={scan.isPending ? undefined : close}
        onAccessibilityEscape={close}
        backdropClassName="bg-lhlScrim/75"
        containerClassName="items-center justify-center px-[24px]"
        cardClassName="w-full items-center gap-[16px] rounded-[16px] bg-lhlSurface p-[24px]"
      >
        <Text className="font-roboto-semibold text-center text-[12px] text-lhlAccent">
          SCAN A MEMBER
        </Text>

        {!permission ? (
          <ActivityIndicator color={colors.brand} />
        ) : !permission.granted ? (
          <View className="w-full items-center gap-[12px]">
            <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
              Loop uses the camera only to read the member’s check-in pass.
            </Text>
            <View className="w-full flex-row">
              {permission.canAskAgain ? (
                <ConsoleButton
                  label="Allow camera"
                  variant="primary"
                  size="large"
                  onPress={() => void requestPermission()}
                />
              ) : (
                <ConsoleButton
                  label="Open Settings"
                  variant="primary"
                  size="large"
                  onPress={() => void Linking.openSettings()}
                />
              )}
            </View>
          </View>
        ) : showingResult ? (
          <View className="w-full items-center gap-[12px] py-[8px]">
            {scan.isPending ? (
              <ActivityIndicator color={colors.brand} />
            ) : result ? (
              <>
                {/* Note 4. */}
                {hasAvatar(result.user) ? (
                  <View
                    className="items-center justify-center overflow-hidden rounded-full border border-lhlBorderSoft"
                    style={{ width: FACE_SIZE, height: FACE_SIZE }}
                    accessible
                    accessibilityRole="image"
                    accessibilityLabel={`Profile photo of ${result.user.first_name}`.trim()}
                  >
                    <AvatarDisplay user={result.user} size={FACE_SIZE} />
                  </View>
                ) : (
                  <InitialsAvatar
                    first={result.user.first_name}
                    last={result.user.last_name}
                    size={44}
                    large
                  />
                )}
                <Text className="font-roboto-semibold text-center text-[20px] text-lhlInk">
                  {`${result.user.first_name} ${result.user.last_name}`.trim() || result.user.email}
                </Text>
                {personLine(result.user) ? (
                  <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
                    {personLine(result.user)}
                  </Text>
                ) : null}
                <Text className="font-roboto text-center text-[12px] text-lhlSecondaryTextGrey">
                  Check this is them before they go in.
                </Text>
                <View className="rounded-[4px] bg-lhlSageFill px-[8px] py-[4px]">
                  <Text className="font-roboto-semibold text-[14px] text-lhlSageText">
                    {result.already_checked_in
                      ? 'Already checked in'
                      : `Checked in${result.points_awarded > 0 ? ` · +${result.points_awarded} pts` : ''}`}
                  </Text>
                </View>
              </>
            ) : (
              <Text className="font-roboto text-center text-[14px] text-lhlDestructiveRed">
                {describeScanError(scan.error)}
              </Text>
            )}
          </View>
        ) : visible ? (
          // Only mounted while visible, so the camera is released on close.
          <View
            className="overflow-hidden rounded-[16px] border border-lhlBorderSoft"
            style={{ width: CAMERA_SIZE, height: CAMERA_SIZE }}
          >
            <CameraView
              style={{ flex: 1 }}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              onBarcodeScanned={onScanned}
            />
          </View>
        ) : null}

        {!showingResult && permission?.granted ? (
          <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
            Ask them to open My check-in pass, then hold your phone over it.
          </Text>
        ) : null}
        {hint ? (
          <Text className="font-roboto text-center text-[12px] text-lhlDestructiveRed">{hint}</Text>
        ) : null}

        <View className="w-full flex-row gap-[12px]">
          <ConsoleButton label="Done" size="large" onPress={close} />
          {showingResult && !scan.isPending ? (
            <ConsoleButton label="Scan next" variant="primary" size="large" onPress={scanNext} />
          ) : null}
        </View>
      </ModalDialogFrame>
    </Modal>
  );
}
