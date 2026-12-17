// Member "Check in" scanner (LOOP-366).
//
// Opened from the org page's Check in action (Figma 10463:39671). Scans the
// door QR an officer shows (10463:41788), which encodes
// longhornloop://checkin/{eventId}?t=TOKEN, and hands it to the check-in
// result screen (app/checkin/[eventId].tsx) — the same screen the OS camera
// lands on when it opens that link directly, so both paths share one set of
// success / not-open / closed / expired states.
//
// Calls that are not obvious:
//
// 1. ONE SCAN, THEN STOP. onBarcodeScanned fires for every frame the code is
//    in view; the ref latches on the first well-formed link so the result
//    screen is pushed once, not thirty times. A code that is NOT a check-in
//    link (a menu, a Wi-Fi code) is ignored with a hint rather than navigated
//    to — the scanner only ever opens Loop's own deep link.
//
// 2. router.replace, not push: Back from the result should return to the org
//    page, not to a live camera that would immediately rescan the same code.
//
// 3. Permission is asked here, at the moment of use, with the reason in
//    app.json's expo-camera plugin string. A denied permission that can no
//    longer be asked (canAskAgain false) points at Settings instead of a
//    button that does nothing.
//
// 4. "SHOW MY PASS INSTEAD" opens app/checkin/pass.tsx, the member's own
//    signed code for an officer to scan ("Scan a member"). It sits here
//    because this is where someone who can't scan the door already is --
//    including with the camera denied, so it shows in every state.
//
// 5. THE CAMERA RUNS ONLY WHILE THIS SCREEN IS FOCUSED. Pushing the pass
//    screen leaves this one mounted underneath in the root stack, and a
//    mounted CameraView keeps the rear camera on (iOS green dot, battery) and
//    keeps firing onBarcodeScanned. If it then caught the door QR behind the
//    member's phone, router.replace would swap out the pass screen while the
//    officer was scanning it. Unmounting on blur releases the camera; it
//    remounts when the member comes back.

import { ConsoleButton } from '@/app/components/org/console/ConsoleUi';
import { useThemeColors } from '@/app/lib/themeColors';
import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import { MEMBER_PASS_PREFIX, parseCheckinDeepLink } from '@/shared/checkin';
import { type BarcodeScanningResult, CameraView, useCameraPermissions } from 'expo-camera';
import { useIsFocused, useRouter } from 'expo-router';
import React, { useRef, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

/** The square guide drawn over the preview; the frame's QR is 220 in a 23-padded tile. */
const GUIDE_SIZE = 266;

export default function CheckinScanScreen() {
  const colors = useThemeColors();
  const router = useRouter();
  const focused = useIsFocused();
  const [permission, requestPermission] = useCameraPermissions();
  const latched = useRef(false);
  const [hint, setHint] = useState<string | null>(null);

  const onScanned = ({ data }: BarcodeScanningResult) => {
    if (latched.current) return;
    const parsed = parseCheckinDeepLink(data);
    if (!parsed) {
      // A member pass held up to this camera by mistake (two members swapping
      // phones): say what it is rather than the generic hint.
      if (data.startsWith(MEMBER_PASS_PREFIX)) {
        setHint('That’s a member pass. Officers scan it from Live Check-in.');
        return;
      }
      setHint('That isn’t a Loop check-in code. Scan the code at the door.');
      return;
    }
    latched.current = true;
    router.replace({
      pathname: '/checkin/[eventId]',
      params: { eventId: String(parsed.eventId), t: parsed.token },
    });
  };

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top', 'bottom']}>
      <View className="flex-row items-center gap-[14px] px-[20px] py-[12px]">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          hitSlop={12}
          onPress={() => router.back()}
          className="flex-row items-center gap-[14px]"
        >
          <ArrowLeftIcon width={15} height={15} color={colors.ink} />
          <Text
            accessibilityRole="header"
            className="font-roboto-semibold text-[19px] leading-[28.5px] text-lhlInk"
          >
            Check in
          </Text>
        </Pressable>
      </View>

      {!permission ? (
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator color={colors.brand} />
        </View>
      ) : !permission.granted ? (
        // Note 3.
        <View className="flex-1 items-center justify-center gap-[16px] px-[30px]">
          <Text className="font-roboto-semibold text-center text-[16px] text-lhlInk">
            Camera access needed
          </Text>
          <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
            Loop uses the camera only to read the check-in code an officer shows at the door.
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
      ) : (
        <View className="flex-1 items-center gap-[16px] px-[20px] pt-[24px]">
          <View
            className="overflow-hidden rounded-[16px] border border-lhlBorderSoft"
            style={{ width: GUIDE_SIZE, height: GUIDE_SIZE }}
          >
            {/* Note 5. */}
            {focused ? (
              <CameraView
                style={{ flex: 1 }}
                facing="back"
                barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                onBarcodeScanned={onScanned}
              />
            ) : null}
          </View>
          <Text className="font-roboto-semibold text-center text-[16px] text-lhlInk">
            Scan the code at the door
          </Text>
          <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
            Ask an officer to open Self check-in QR, then hold your phone over it.
          </Text>
          {hint ? (
            <Text className="font-roboto text-center text-[12px] text-lhlDestructiveRed">
              {hint}
            </Text>
          ) : null}
        </View>
      )}

      {/* Note 4. */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Show my check-in pass for an officer to scan"
        hitSlop={8}
        onPress={() => router.push('/checkin/pass')}
        className="items-center px-[20px] py-[16px]"
      >
        <Text className="font-roboto-semibold text-[14px] text-lhlAccent">
          Can’t scan? Show my pass instead
        </Text>
      </Pressable>
    </SafeAreaView>
  );
}
