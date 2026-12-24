import { DuoButton } from '@/app/components/auth/DuoStatusParts';
import IconButton from '@/app/components/buttons/IconButton';
import EmailDomainChips, {
  emailDomainAccessoryProps,
} from '@/app/components/inputs/EmailDomainChips';
import TextInputField from '@/app/components/inputs/TextInputField';
import { API_BASE_URL } from '@/app/config/api';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { announce, useAnnounceAlert } from '@/app/lib/a11y';
import * as haptics from '@/app/lib/haptics';
import { EMAIL_INPUT } from '@/app/lib/inputPresets';
import { useThemeColors } from '@/app/lib/themeColors';
import { useUtSignIn, utSignInErrorMessage } from '@/app/lib/utSignIn';
import { UT_EMAIL_ERROR, isAllowedUTEmail } from '@/shared/utEmail';
import { RESEND_COOLDOWN_MS, TOO_MANY_CODES_MESSAGE } from '@/shared/verificationCode';
import { useRouter } from 'expo-router';
import { ArrowLeftIcon, WarningCircleIcon } from 'phosphor-react-native';
import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

/*
 * Login v2 (LOOP-400, Figma "Login" frames, 402pt wide → a 362pt column inside
 * 20pt gutters). Every size below is copied from Figma Dev Mode, not eyeballed.
 *
 * WHAT IS DELIBERATELY MISSING. The frames carry a Password field and a
 * "Forgot password?" link. Neither is built, and that is a security decision,
 * not an omission: the UT password must only ever be typed on UT's own SAML
 * login page, never into this app (see app/lib/utSignIn.ts). "Log in with
 * Duo" hands off to that page (UT asks for the EID there; nothing pre-fills).
 *
 * WHY THE OLD EMAIL-CODE LOGIN IS STILL HERE. useUtSignIn() runs the real
 * SAML hand-off since LOOP-401, but UT ISO still has to switch the app on as a
 * service provider (LOOP-390), it has no return URL on web, and some EIDs
 * release no @utexas.edu address. "Email me a code instead" covers all three
 * with the exact send-code mode:'login' request this screen always made.
 *
 * Not built on FlowLayout: its 32pt title, 70pt top inset and keyboard-aware
 * scroll belong to the onboarding steps, and this design wants a 24pt H2 and a
 * footer that rides up with the keyboard (Figma "Focused" frame), which a
 * footer outside a KeyboardAwareScrollView never does on iOS.
 */

/** Helper under an invalid field. Figma's copy; UT_EMAIL_ERROR stays for server rejections. */
const INVALID_EMAIL_HELPER = 'Use your @utexas.edu email to log in.';

export default function LoginPage() {
  const router = useRouter();
  const colors = useThemeColors();
  const { update } = useOnboarding();
  const utSignIn = useUtSignIn();

  const [fieldEmail, setFieldEmail] = useState('');
  // Drives the Android inline domain chips (iOS attaches them to the keyboard).
  const [emailFocused, setEmailFocused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // Set once the person has left the field or tried to submit. Invalid styling
  // waits for it: going red on the first keystroke of "jd" scolds someone
  // who simply hasn't finished typing. After that it tracks live, so fixing
  // the address clears the red the moment it becomes valid.
  const [attempted, setAttempted] = useState(false);

  // LOOP-255: the same allow-list the Worker enforces. A generic email
  // regex here let people fill the form and get rejected on submit.
  const isEmailValid = isAllowedUTEmail(fieldEmail);
  const showInvalid = attempted && !isEmailValid;
  const busy = loading || utSignIn.isLoading;

  // The banner below already has role="alert" + a live region, but VoiceOver
  // ignores live regions and TalkBack doesn't speak one that has only just
  // been mounted — so a failed sign-in was silent on both. See app/lib/a11y.ts.
  useAnnounceAlert(error);

  /**
   * Request the code here rather than letting the verification screen do it.
   *
   * This screen previously only stashed the email and navigated, with a
   * "call backend here" TODO. It appeared to work because AccountVerification
   * sends a code from a mount effect — but that meant every failure surfaced
   * one screen too late, on a page already showing six empty code boxes, and
   * an unregistered address was walked straight into creating an account.
   *
   * `mode: 'login'` is what makes the server answer ACCOUNT_NOT_FOUND instead
   * of issuing a code. We only navigate once a code is genuinely on its way.
   */
  const sendLoginCode = async () => {
    if (!isEmailValid || loading) return;

    const email = fieldEmail.trim().toLowerCase();
    setLoading(true);
    setError(null);

    try {
      const res = await fetch(`${API_BASE_URL}/auth/send-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, mode: 'login' }),
      });
      const result = await res.json().catch(() => ({}) as { error?: string });

      if (!res.ok) {
        if (result.error === 'ACCOUNT_NOT_FOUND') {
          setError("We couldn't find an account with that email. Try signing up instead.");
        } else if (result.error === 'INVALID_UT_EMAIL') {
          setError(UT_EMAIL_ERROR);
        } else if (result.error === 'SEND_FAILED') {
          // The server rolled its write back, so "try again" is honest advice
          // here — there is no cooldown standing in the way.
          setError("We couldn't send your code right now. Please try again.");
        } else if (result.error === 'TOO_MANY_CODES') {
          setError(TOO_MANY_CODES_MESSAGE);
        } else if (result.error === 'RESEND_TOO_SOON') {
          // A code from a moment ago is still valid, so this is not a failure
          // worth stopping on — send them to type the one they already have.
          // retryAfterMs carries the server's remaining wait so Resend is
          // shown locked with a countdown, not as a button that will 429.
          update({ email });
          router.push(
            `/AccountVerification?sent=1&retryAfterMs=${Number(result.retryAfterMs) || 0}`,
          );
          return;
        } else {
          setError('Something went wrong sending your code. Please try again.');
        }
        return;
      }

      update({ email });
      // ?sent=1 tells the verification screen a code is already in flight, so
      // it doesn't fire a second /auth/send-code and immediately trip the
      // cooldown it just created — and retryAfterMs tells it that cooldown is
      // running, since a successful send has no 429 to read it from.
      router.push(`/AccountVerification?sent=1&retryAfterMs=${RESEND_COOLDOWN_MS}`);
    } catch {
      setError('Network error. Please check your connection and try again.');
    } finally {
      setLoading(false);
    }
  };

  /**
   * Speaks the field helper on a submit attempt (Return key, or the email-code
   * link) with a bad address. Only here, not whenever the helper appears: it
   * also toggles live while someone edits the field after a first attempt,
   * and announcing on every keystroke would talk over the screen reader's own
   * typing echo. The helper has no live region of its own, hence the plain
   * `announce`, which covers web as well.
   */
  const announceInvalidEmail = () => announce(INVALID_EMAIL_HELPER);

  /** Validates first so an invalid address shows the field's error state, not a silent no-op. */
  const handleEmailCode = () => {
    setAttempted(true);
    if (!isEmailValid) {
      announceInvalidEmail();
      return;
    }
    if (busy) return;
    void sendLoginCode();
  };

  const handleDuo = async () => {
    setAttempted(true);
    if (!isEmailValid) {
      announceInvalidEmail();
      return;
    }
    if (busy) return;
    setError(null);
    // The address isn't sent anywhere: /saml/login takes no login hint, so
    // UT's page asks for the EID itself (see app/lib/utSignIn.ts). Requiring
    // a valid one first keeps LOOP-400's single-form design honest about
    // who this is for. On success the hook owns the session and navigation.
    const result = await utSignIn.signIn();
    if (result.ok) return;
    if (result.error === 'DUO_FAILED') {
      haptics.error();
      router.push('/DuoFailed');
      return;
    }
    // null for CANCELLED: closing UT's page was their choice, not an error.
    setError(utSignInErrorMessage(result.error));
  };

  // Web has no UT return URL, so signIn() would always answer
  // UT_SSO_UNAVAILABLE there (LOOP-400). Route the obvious path (button and
  // Return key) to the emailed code instead of a guaranteed error banner.
  // `available` is also false on native while UT sign-in is paused for ISO
  // approval (UT_SIGN_IN_ENABLED in app/lib/utSignIn.ts), so every platform
  // gets this emailed-code layout until then.
  const primaryAction = utSignIn.available ? handleDuo : handleEmailCode;

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top', 'bottom']}>
      {/* iOS only: Android resizes the window for the keyboard itself, and
          padding on top of that double-lifts the footer. Same split as
          settings/feedback.tsx. */}
      <KeyboardAvoidingView
        className="flex-1"
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          className="flex-1"
          contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, rowGap: 28 }}
          keyboardShouldPersistTaps="handled"
        >
          {/* Header row: 24pt tall, the arrow 24x24. */}
          <View className="h-[24px] flex-row items-center gap-[14px]">
            {/* 44 box (app/lib/sizing.ts), pulled back into the 24pt row. */}
            <IconButton
              accessibilityLabel="Go back"
              onPress={() => router.back()}
              align="start"
              className="-my-[10px]"
            >
              <ArrowLeftIcon size={24} color={colors.ink} />
            </IconButton>
          </View>

          <View className="gap-[8px]">
            {/* LHL H2: 500 24/28. */}
            <Text
              accessibilityRole="header"
              className="font-roboto-medium text-[24px] leading-[28px] text-lhlInk"
            >
              Welcome back!
            </Text>
            {/* LHL H4: 600 16/19, slate. */}
            <Text className="font-roboto-semibold text-[16px] leading-[19px] text-lhlSecondaryTextGrey">
              Staying in the Loop? Log in to pick up where you left off.
            </Text>
          </View>

          {/* Sign-in failures go in a banner above the form (Figma "Incorrect"
              frame), separate from the field's own helper: the field says
              "this address is wrong", the banner says "signing in failed". */}
          {error && (
            <View
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
              className="flex-row items-start gap-[8px] rounded-[8px] border border-lhlDestructiveRed bg-lhlDestructiveTint px-[12px] py-[10px]"
            >
              <WarningCircleIcon size={16} color={colors.destructive} weight="fill" />
              <Text className="flex-1 font-roboto-medium text-[14px] leading-[16px] text-lhlDestructiveRed">
                {error}
              </Text>
            </View>
          )}

          <View>
            <TextInputField
              {...EMAIL_INPUT}
              {...emailDomainAccessoryProps}
              label="UT Email"
              placeholder="Enter your UT email"
              height={40}
              borderRadius={8}
              idleBorderClassName="border-lhlDivider"
              invalid={showInvalid}
              clearable={true}
              returnKeyType="go"
              // Return is a submit attempt: it shows the invalid state on a
              // bad address and otherwise runs the primary action (Duo, or
              // the emailed code on web where Duo can't return).
              onSubmitEditing={primaryAction}
              onFocus={() => setEmailFocused(true)}
              onBlur={() => {
                setEmailFocused(false);
                // An empty field the person merely tapped through isn't wrong yet.
                if (fieldEmail.trim()) setAttempted(true);
              }}
              value={fieldEmail}
              onChangeText={(text) => {
                setFieldEmail(text);
                setError(null);
              }}
            />
            {/* LOOP-400: @utexas.edu / @my.utexas.edu / @eid.utexas.edu chips. */}
            <EmailDomainChips
              value={fieldEmail}
              focused={emailFocused}
              onChange={(next) => {
                setFieldEmail(next);
                setError(null);
              }}
            />
            {showInvalid && (
              <View className="mt-[6px] flex-row items-center gap-[4px]">
                <WarningCircleIcon size={14} color={colors.destructive} weight="fill" />
                {/* LHL Semibold P: 600 12/14. */}
                <Text className="font-roboto-semibold text-[12px] leading-[14px] text-lhlDestructiveRed">
                  {INVALID_EMAIL_HELPER}
                </Text>
              </View>
            )}
          </View>
        </ScrollView>

        {/* Pinned footer, inside the KeyboardAvoidingView so it sits right on
            top of the keyboard while typing (Figma "Focused"). Column, gap 14. */}
        <View className="gap-[14px] px-[20px] pb-[12px] pt-[12px]">
          {/* DuoButton, not PrimaryButton: PrimaryButton's label only renders
              600 on web, and Figma wants LHL H3 (600 20/23) here, matching
              the Duo screens this hands off to (LOOP-400).

              On web there is no UT return URL (utSignIn.available is false),
              so Duo would always fail there; the code path becomes the
              primary action instead of a dead-end orange button. Same on
              native while UT sign-in is paused for ISO (LOOP-390). */}
          <DuoButton
            label={utSignIn.available ? 'Log in with Duo' : 'Email me a code'}
            muted={!isEmailValid}
            disabled={!isEmailValid || busy}
            onPress={primaryAction}
            loading={utSignIn.available ? utSignIn.isLoading : loading}
            loadingLabel={utSignIn.available ? 'Opening UT login...' : 'Sending code...'}
          />

          {/* LOOP-390 fallback. Small and secondary so the design's single
              primary action stays primary; remove once UT SSO is live
              everywhere (see the header comment). */}
          {utSignIn.available && (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: busy, busy: loading }}
              disabled={busy}
              onPress={handleEmailCode}
              // A 44-tall target (app/lib/sizing.ts) instead of a 16pt line + slop.
              className="min-h-tap justify-center self-center"
            >
              <Text className="text-center font-roboto-semibold text-[14px] leading-[16px] text-lhlAccent">
                {loading ? 'Sending code...' : 'Email me a code instead'}
              </Text>
            </Pressable>
          )}

          <Pressable
            accessibilityRole="button"
            onPress={() => router.push('/RegisterPage')}
            // A 44-tall target (app/lib/sizing.ts); it was the bare 16pt line.
            className="min-h-tap justify-center self-center"
          >
            {/* LHL Mid P: 400 14/16. text-lhlInk, not the default: with no
                colour set RN renders black, invisible on the dark background. */}
            <Text className="text-center font-roboto text-[14px] leading-[16px] text-lhlInk">
              {'New to Loop? '}
              <Text className="font-roboto-semibold text-lhlAccent">Create an account</Text>
            </Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
