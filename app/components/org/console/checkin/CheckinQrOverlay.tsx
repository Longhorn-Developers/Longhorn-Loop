// "Self check-in" QR overlay (LOOP-366, Figma 10463:41788).
//
// The officer props their phone at the door; members scan the code with the
// Loop scanner (or the OS camera — the code is the longhornloop:// deep link)
// and are checked in by POST /events/:id/checkin.
//
// Calls that are not obvious from the markup:
//
// 1. THE TOKEN ROTATES. GET /events/:id/checkin-qr signs the current
//    60-second slot and says how long it has left (refresh_in_ms), so the
//    query refetches on THAT schedule rather than a blind interval — a fixed
//    60 s poll started mid-slot would show a dead code for up to a minute. The
//    Worker also accepts the previous slot, so a member scanning in the
//    second the code changes is not refused. A small slack is added so the
//    refetch lands after the boundary, not just before it.
//
// 2. THE CODE IS ALWAYS BLACK ON WHITE. Phone scanners (AVFoundation, ML Kit)
//    read dark-on-light reliably and inverted codes poorly, so the QR tile
//    keeps its white fill and black modules in dark mode too. That is the one
//    theme-exempt surface here; the card around it follows the theme.
//
// 3. The frame's dimensions are fractional (a 220.563 code in a 22.817-padded,
//    1.901-bordered, 15.211-radius tile — it was scaled in Figma); they are
//    rounded to 220 / 23 / 2 / 15 here.

import ModalDialogFrame from '@/app/components/modals/ModalDialogFrame';
import { ConsoleButton } from '@/app/components/org/console/ConsoleUi';
import {
  type CheckinQrResponse,
  windowLine,
} from '@/app/components/org/console/checkin/checkinTypes';
import { api } from '@/app/lib/api';
import { events as eventKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import { useQuery } from '@tanstack/react-query';
import React from 'react';
import { ActivityIndicator, Modal, Text, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';

const QR_SIZE = 220;
/** Note 1: refetch this long after the slot boundary. */
const ROTATION_SLACK_MS = 500;

export default function CheckinQrOverlay({
  visible,
  eventId,
  title,
  token,
  onClose,
}: {
  visible: boolean;
  eventId: number;
  /** "Spring Mixer · Texas Union" — event title and short location. */
  title: string;
  token: string | null;
  onClose: () => void;
}) {
  const colors = useThemeColors();
  const qr = useQuery({
    queryKey: eventKeys.checkinQr(eventId),
    queryFn: () => api.get<CheckinQrResponse>(`/events/${eventId}/checkin-qr`, { token }),
    enabled: visible && !!token,
    // Note 1. A token is never "fresh" past its slot, and never reused from a
    // previous opening of the overlay.
    staleTime: 0,
    gcTime: 0,
    refetchInterval: (query) =>
      visible ? (query.state.data?.refresh_in_ms ?? 60_000) + ROTATION_SLACK_MS : false,
    refetchIntervalInBackground: false,
  });

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      {/* The scrim used to WRAP the card as a Pressable labelled "Close QR
          code". On iOS that made the whole overlay a single VoiceOver button:
          the event title, the check-in status line and Done were unreachable,
          and all VoiceOver could do was close it. The scrim is now a sibling
          hidden from assistive tech, and Done is the accessible way out — see
          ModalDialogFrame. Tap-outside-to-close is unchanged. */}
      <ModalDialogFrame
        label={`Self check-in QR code, ${title}`}
        onBackdropPress={onClose}
        onAccessibilityEscape={onClose}
        backdropClassName="bg-lhlScrim/75"
        containerClassName="items-center justify-center px-[30px]"
        cardClassName="w-full items-center gap-[16px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface p-[24px]"
      >
        <Text className="font-roboto-semibold text-center text-[12px] text-lhlAccent">
          SELF CHECK-IN
        </Text>
        <Text
          accessibilityRole="header"
          className="font-roboto-bold text-center text-[20px] text-lhlInk"
        >
          {title}
        </Text>

        {/* Note 2: theme-exempt white tile so the code always scans. */}
        <View
          className="items-center justify-center rounded-[15px] border-2 border-lhlBorderSoft p-[23px]"
          style={{ backgroundColor: '#FFFFFF' }}
        >
          <View style={{ width: QR_SIZE, height: QR_SIZE }} className="items-center justify-center">
            {qr.data ? (
              <QRCode
                value={qr.data.deep_link}
                size={QR_SIZE}
                // theme-exempt: see note 2.
                color="#000000"
                backgroundColor="#FFFFFF"
                ecl="M"
              />
            ) : qr.isError ? (
              <Text className="font-roboto text-center text-[14px] text-lhlDestructiveRed">
                Couldn’t load the code. Close and try again.
              </Text>
            ) : (
              <ActivityIndicator color={colors.brand} />
            )}
          </View>
        </View>

        <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
          {qr.data && qr.data.window.paused
            ? 'Check-in is paused — scans will be refused until you resume'
            : qr.data && !qr.data.window.is_open
              ? 'Check-in isn’t open right now — scans will be refused'
              : 'Members scan this at the door'}
        </Text>
        <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
          {windowLine(qr.data?.window)}
        </Text>
        <View className="w-full flex-row">
          <ConsoleButton label="Done" variant="primary" size="large" onPress={onClose} />
        </View>
      </ModalDialogFrame>
    </Modal>
  );
}
