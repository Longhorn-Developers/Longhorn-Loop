import { DuoButton, DuoStatusBadge, DuoStatusMessage } from '@/app/components/auth/DuoStatusParts';
import LonghornLoopLogo from '@/app/components/icons/LonghornLoopLogo';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback } from 'react';
import { BackHandler, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

/*
 * Duo Success (LOOP-401, Figma "Duo Success"). Reached only from useUtSignIn()
 * once the session is already stored, so there is no back arrow: going back
 * would land on a login form for someone who is signed in.
 *
 * Layout from Figma: a spacer that fills the frame (column, centred, gap 20)
 * holding the 189pt cream badge and the message, then a footer (gap 14) with
 * the one 362x55 button. Figma's "Duo Details" card (Method / Status rows) is
 * display:none in the frame, so it is not built.
 */
export default function DuoSuccess() {
  const router = useRouter();
  const { onboardingComplete } = useOnboarding();

  // The same split AccountVerification makes after an emailed code:
  // useUtSignIn() wrote onboardingComplete from /users/me just before
  // navigating here, so both sign-in paths land in the same place.
  const handleContinue = () => {
    router.replace(onboardingComplete ? '/(tabs)/home' : '/CreateAccount');
  };

  // Android's back button: swallow it rather than leave a signed-in user on
  // whatever is under this screen. useUtSignIn already dismissed the auth
  // stack; this covers a stack it couldn't dismiss (e.g. a deep link here).
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
      return () => sub.remove();
    }, []),
  );

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top', 'bottom']}>
      {/* No iOS swipe-back for the same reason as the hardware back above. */}
      <Stack.Screen options={{ gestureEnabled: false }} />
      <View className="flex-1 px-[20px] pb-[12px]">
        <View className="flex-1 items-center justify-center gap-[20px]">
          <DuoStatusBadge tone="success">
            {/* Figma's mark group is 148.13x150.25 with the disc inset
                10.81% / 10.25% inside it, i.e. a 116.10x119.45 disc. That disc
                is the Loop logo (orange circle, cream tower), reused rather
                than redrawn. The group's empty margin held the confetti layer,
                which is not built. */}
            <View className="h-[150.25px] w-[148.13px] items-center justify-center">
              <LonghornLoopLogo size={116.1} height={119.45} />
            </View>
          </DuoStatusBadge>
          <DuoStatusMessage
            title={'You\u2019re in!'}
            body={'Welcome back to Loop \u2014 let\u2019s see what\u2019s happening on campus.'}
          />
        </View>

        <View className="gap-[14px]">
          <DuoButton label="Continue to Loop" onPress={handleContinue} />
        </View>
      </View>
    </SafeAreaView>
  );
}
