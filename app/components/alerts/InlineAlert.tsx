import { useAnnounceAlert } from '@/app/lib/a11y';
import React from 'react';
import { Text, View } from 'react-native';

interface InlineAlertProps {
  message: string;
  textColor?: string;
  borderColor?: string;
  backgroundColor?: string;
}

export default function InlineAlert({
  message,
  textColor = 'hsla(0, 100%, 41%, 1)',
  borderColor = 'hsla(0, 100%, 41%, 1)',
  backgroundColor = 'hsla(351, 76%, 95%, 1)',
}: InlineAlertProps) {
  // These banners carry the sign-in / code / onboarding validation errors and
  // appear in response to a button press, while screen-reader focus stays on
  // that button — so without an announcement a VoiceOver or TalkBack user
  // pressed "Next" and heard nothing at all. See app/lib/a11y.ts for why iOS,
  // Android and web each need something different here.
  useAnnounceAlert(message);

  // Nothing to say, nothing to render. Every caller already guards on the
  // message, but this also keeps useAnnounceAlert's Android contract true:
  // an empty -> text change must mean this live-region view was just mounted
  // (a mounted view's text change is spoken by the live region itself, and
  // the imperative call on top of it would read the message twice).
  if (!message) return null;

  return (
    <View
      // role="alert" on web (spoken by the browser on insertion) and the
      // alert role on Android. 'polite' rather than 'assertive': the error is
      // the direct result of the button the user just pressed, so it is heard
      // right after TalkBack finishes the button's own feedback, and assertive
      // would cut that feedback off mid-word. Matches LoginPage / DuoFailed.
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      // min-h, not a fixed h-[40px]: the fixed height clipped any message
      // longer than one line (e.g. the "Removed …" majors notice) and every
      // message once Dynamic Type / Android font scale was raised. py-[8px]
      // instead of p-3's 12px keeps a single line at exactly the old 40px
      // (2 border + 16 padding + 20 line + 1 text pb), so short messages look
      // the same as before.
      className="flex-row items-center min-h-[40px] px-3 py-[8px] rounded-[4px]"
      style={{
        backgroundColor,
        borderColor,
        borderWidth: 1,
      }}
    >
      {/* flex-1 so a long message wraps inside the box instead of running past
          its right edge. font-roboto-medium, not font-['Roboto-Flex'] +
          font-medium: RN can't pick a weight off the variable font, so the old
          pair rendered at 400 on native (see CLAUDE.md "Fonts"). */}
      <Text className="flex-1 font-roboto-medium text-sm pb-[1px]" style={{ color: textColor }}>
        {message}
      </Text>
    </View>
  );
}
