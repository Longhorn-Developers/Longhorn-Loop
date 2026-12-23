import InlineAlert from '@/app/components/alerts/InlineAlert';
import PrimaryButton from '@/app/components/buttons/PrimaryButton';
import EmailDomainChips, {
  emailDomainAccessoryProps,
} from '@/app/components/inputs/EmailDomainChips';
import TextInputField from '@/app/components/inputs/TextInputField';
import FlowLayout from '@/app/components/layouts/FlowLayout';
import { API_BASE_URL } from '@/app/config/api';
import { EMAIL_INPUT, FAMILY_NAME_INPUT, GIVEN_NAME_INPUT } from '@/app/lib/inputPresets';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { UT_EMAIL_ERROR, isAllowedUTEmail } from '@/shared/utEmail';
import { RESEND_COOLDOWN_MS, TOO_MANY_CODES_MESSAGE } from '@/shared/verificationCode';
import { useRouter } from 'expo-router';
import React, { useRef, useState } from 'react';
import type { TextInputInstance } from 'react-native';
import { View } from 'react-native';

export default function RegisterPage() {
  const router = useRouter();
  const { update } = useOnboarding();

  const [fieldFirstName, setFieldFirstName] = useState('');
  const [fieldLastName, setFieldLastName] = useState('');
  const [fieldEmail, setFieldEmail] = useState('');
  // Drives the Android inline domain chips (iOS attaches them to the keyboard).
  const [emailFocused, setEmailFocused] = useState(false);
  const [alertMessage, setAlertMessage] = useState('');
  const [loading, setLoading] = useState(false);
  // Return on the keyboard walks first name -> last name -> email.
  const lastNameRef = useRef<TextInputInstance>(null);
  const emailRef = useRef<TextInputInstance>(null);

  // LOOP-255: the same allow-list the Worker enforces.
  const isEmailValid = isAllowedUTEmail(fieldEmail);

  const validateForm = () => {
    if (!fieldFirstName.trim()) {
      return 'Please enter your first name.';
    }
    if (!fieldLastName.trim()) {
      return 'Please enter your last name.';
    }
    if (!isEmailValid) {
      return UT_EMAIL_ERROR;
    }
    return '';
  };

  // Computed every render (cheap) so the Sign Up button's look and its
  // screen-reader hint track the same check a press runs.
  const formError = validateForm();

  const handleSubmit = async () => {
    const error = validateForm();
    if (error) {
      setAlertMessage(error);
      return;
    }

    setLoading(true);
    setAlertMessage('');

    try {
      const email = fieldEmail.trim().toLowerCase();
      const res = await fetch(`${API_BASE_URL}/auth/send-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });

      const data = await res.json();

      // RESEND_TOO_SOON is not a failure here (LOOP-302). It means a code for
      // this address went out a moment ago — typically from this same screen,
      // before the user tapped back off the verification step to check their
      // email and then tapped Continue again. That code is still valid. The
      // old alert stranded them on this page with "please wait", no idea how
      // long, and no way forward to type the code they already had.
      const tooSoon = !res.ok && data.error === 'RESEND_TOO_SOON';

      if (!res.ok && !tooSoon) {
        if (data.error === 'INVALID_UT_EMAIL') {
          setAlertMessage(UT_EMAIL_ERROR);
        } else if (data.error === 'SEND_FAILED') {
          setAlertMessage("We couldn't send your code right now. Please try again.");
        } else if (data.error === 'TOO_MANY_CODES') {
          setAlertMessage(TOO_MANY_CODES_MESSAGE);
        } else {
          setAlertMessage('Something went wrong. Please try again.');
        }
        return;
      }

      // Store user info and navigate to verification
      update({
        firstName: fieldFirstName.trim(),
        lastName: fieldLastName.trim(),
        email,
      });
      // ?sent=1: a code is already out (just now, or from the earlier send
      // that caused the 429). Without it the verification screen sends a
      // second one on mount and immediately trips the cooldown.
      // retryAfterMs: so Resend shows the real wait instead of looking
      // available while the server would refuse it.
      const retryAfterMs = tooSoon ? data.retryAfterMs : RESEND_COOLDOWN_MS;
      router.push(`/AccountVerification?sent=1&retryAfterMs=${Number(retryAfterMs) || 0}`);
    } catch (_err) {
      setAlertMessage('Network error. Please check your connection.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <FlowLayout
      title="Welcome!"
      subTitle="Start by creating an account."
      onBackPress={() => router.back()}
    >
      {alertMessage && (
        <View className="mt-4">
          <InlineAlert message={alertMessage} />
        </View>
      )}

      <View className="mt-[42px]">
        <TextInputField
          {...GIVEN_NAME_INPUT}
          label="First Name"
          placeholder="Enter your first name"
          clearable={true}
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => lastNameRef.current?.focus()}
          value={fieldFirstName}
          onChangeText={(text) => {
            setFieldFirstName(text);
            setAlertMessage('');
          }}
        />
      </View>

      <View className="mt-4">
        <TextInputField
          {...FAMILY_NAME_INPUT}
          ref={lastNameRef}
          label="Last Name"
          placeholder="Enter your last name"
          clearable={true}
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => emailRef.current?.focus()}
          value={fieldLastName}
          onChangeText={(text) => {
            setFieldLastName(text);
            setAlertMessage('');
          }}
        />
      </View>

      <View className="mt-4">
        <TextInputField
          {...EMAIL_INPUT}
          {...emailDomainAccessoryProps}
          ref={emailRef}
          label="UT Email"
          placeholder="Enter your UT email address"
          clearable={true}
          returnKeyType="go"
          // Same path as the button: validates and shows the same alert, and
          // does nothing while a request is in flight.
          onSubmitEditing={() => {
            if (!loading) void handleSubmit();
          }}
          onFocus={() => setEmailFocused(true)}
          onBlur={() => setEmailFocused(false)}
          value={fieldEmail}
          onChangeText={(text) => {
            setFieldEmail(text);
            setAlertMessage('');
          }}
        />
        {/* LOOP-400: the same UT domain chips as Login. */}
        <EmailDomainChips
          value={fieldEmail}
          focused={emailFocused}
          onChange={(next) => {
            setFieldEmail(next);
            setAlertMessage('');
          }}
        />
      </View>

      <View className="mt-[42px]">
        {/* Live while incomplete, like the onboarding Next buttons: a press
            runs validateForm and shows its message in the alert above.
            isFilled follows the WHOLE form, not just the email — keyed on the
            email alone it went orange ("ready") with both names still blank.
            The hint names the first missing field for screen-reader users. */}
        <PrimaryButton
          label={loading ? 'Sending...' : 'Sign Up'}
          isFilled={!formError && !loading}
          onPress={loading ? undefined : handleSubmit}
          accessibilityHint={formError || undefined}
        />
      </View>
    </FlowLayout>
  );
}
