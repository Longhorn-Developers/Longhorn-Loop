import { DuoButton, DuoStatusBadge, DuoStatusMessage } from '@/app/components/auth/DuoStatusParts';
import IconButton from '@/app/components/buttons/IconButton';
import { useAnnounceAlert } from '@/app/lib/a11y';
import * as haptics from '@/app/lib/haptics';
import { useThemeColors } from '@/app/lib/themeColors';
import { useUtSignIn, utSignInErrorMessage } from '@/app/lib/utSignIn';
import { useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { ArrowLeftIcon } from 'phosphor-react-native';
import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Line } from 'react-native-svg';

/** UT ITS help desk, per Figma's "Need help? Contact UT ITS" link. */
const UT_ITS_HELP_URL = 'https://it.utexas.edu/help';

/*
 * Duo Failed (LOOP-401, Figma "Duo Failed"). LoginPage pushes this when UT
 * refuses the sign-in — the Duo push was denied or timed out, or the one-time
 * handoff expired before we could swap it (see app/lib/utSignIn.ts). Closing
 * UT's page is NOT a failure and never lands here.
 *
 * Layout from Figma: header row (back arrow), content gap 28; a spacer that
 * grows (column, centred, gap 20) with the 189pt pink badge holding a white
 * 148x150 ring and a 116pt red X; then a footer (column, centred, gap 14) with
 * Try Again, Back to Log in, and the ITS help link.
 */
export default function DuoFailed() {
  const router = useRouter();
  const colors = useThemeColors();
  const utSignIn = useUtSignIn();
  // Only for retries that fail some OTHER way (no network, our Worker
  // refusing). A second Duo failure keeps this screen as it is: it already
  // says exactly that, and stacking another copy would make Back confusing.
  const [error, setError] = useState<string | null>(null);
  // The error Text has role="alert" + a live region, which VoiceOver ignores
  // and TalkBack doesn't speak on first mount; this covers both (a11y.ts).
  useAnnounceAlert(error);

  // Pushed from LoginPage, so back is the login form. The fallback covers a
  // stack that lost it (a fast-refresh in dev, a future entry point).
  const backToLogin = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/LoginPage');
  };

  const handleTryAgain = async () => {
    setError(null);
    const result = await utSignIn.signIn();
    // On success useUtSignIn() has already replaced this screen with Duo Success.
    if (result.ok) return;
    if (result.error === 'DUO_FAILED') haptics.error();
    setError(utSignInErrorMessage(result.error));
  };

  const openItsHelp = () => {
    // In-app browser rather than Linking: the person comes straight back to
    // Try Again when they close it.
    void WebBrowser.openBrowserAsync(UT_ITS_HELP_URL).catch(() => {});
  };

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top', 'bottom']}>
      <View className="flex-1 gap-[28px] px-[20px] pb-[12px] pt-[12px]">
        {/* Header row: 24pt tall, gap 14, the arrow 24x24 — same as LoginPage. */}
        <View className="h-[24px] flex-row items-center gap-[14px]">
          {/* 44 box (app/lib/sizing.ts), pulled back into the 24pt row. */}
          <IconButton
            accessibilityLabel="Back to log in"
            onPress={backToLogin}
            align="start"
            className="-my-[10px]"
          >
            <ArrowLeftIcon size={24} color={colors.ink} />
          </IconButton>
        </View>

        <View className="flex-1 items-center justify-center gap-[20px]">
          <DuoStatusBadge tone="failure">
            <View className="h-[150px] w-[148px] items-center justify-center rounded-full bg-lhlSurface">
              {/* 116x116 X: two 7pt strokes inset 25% (29pt) from each edge. */}
              <Svg width={116} height={116} viewBox="0 0 116 116">
                <Line
                  x1={29}
                  y1={29}
                  x2={87}
                  y2={87}
                  stroke={colors.destructive}
                  strokeWidth={7}
                  strokeLinecap="round"
                />
                <Line
                  x1={87}
                  y1={29}
                  x2={29}
                  y2={87}
                  stroke={colors.destructive}
                  strokeWidth={7}
                  strokeLinecap="round"
                />
              </Svg>
            </View>
          </DuoStatusBadge>
          <DuoStatusMessage
            title="Duo verification failed"
            body="The push request was denied or timed out. Check your Duo Mobile app and try again."
          />
          {error && (
            <Text
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
              className="text-center font-roboto-semibold text-[12px] leading-[14px] text-lhlDestructiveRed"
            >
              {error}
            </Text>
          )}
        </View>

        <View className="items-center gap-[14px]">
          <DuoButton
            label="Try Again"
            loadingLabel="Opening UT login..."
            loading={utSignIn.isLoading}
            onPress={handleTryAgain}
          />
          <DuoButton
            label="Back to Log in"
            variant="secondary"
            disabled={utSignIn.isLoading}
            onPress={backToLogin}
          />
          {/* A 44-tall target (app/lib/sizing.ts) instead of a 16pt line + slop. */}
          <Pressable
            accessibilityRole="link"
            onPress={openItsHelp}
            className="min-h-tap justify-center self-center"
          >
            {/* LHL Mid P: 400 14/16, slate. */}
            <Text className="text-center font-roboto text-[14px] leading-[16px] text-lhlSecondaryTextGrey">
              Need help? Contact UT ITS
            </Text>
          </Pressable>
        </View>
      </View>
    </SafeAreaView>
  );
}
