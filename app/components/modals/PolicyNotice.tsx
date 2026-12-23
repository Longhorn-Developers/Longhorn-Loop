// Tells a signed-in person once that the privacy policy changed. What it says,
// and when it comes back, is in lib/policyNotice.ts.
//
// Only over the tabs: signed out there is nobody to tell, and onboarding shows
// the current policy itself (and marks it seen).

import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import { openSitePage, PRIVACY_POLICY_URL } from '@/app/config/links';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { hasSeenPolicy, markPolicySeen, POLICY_CHANGE_SUMMARY } from '@/app/lib/policyNotice';
import { useSegments } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Linking, Platform } from 'react-native';

export default function PolicyNotice() {
  const { data } = useOnboarding();
  const segments = useSegments();
  const inApp = !!data.token && segments[0] === '(tabs)';
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!inApp) return;
    let cancelled = false;
    void hasSeenPolicy().then((seen) => {
      if (!cancelled && !seen) setVisible(true);
    });
    return () => {
      cancelled = true;
    };
  }, [inApp]);

  const close = () => {
    setVisible(false);
    void markPolicySeen();
  };

  const read = () => {
    close();
    // openSitePage leaves web to the caller's <a href>; these buttons aren't
    // links, so open the tab here.
    if (Platform.OS === 'web') void Linking.openURL(PRIVACY_POLICY_URL);
    // iOS can't present the browser sheet while the modal is still going away.
    else setTimeout(() => void openSitePage(PRIVACY_POLICY_URL), 400);
  };

  return (
    <ProfileModal
      visible={visible && inApp}
      title="Our Privacy Policy changed"
      body={POLICY_CHANGE_SUMMARY}
      onDismiss={close}
      actions={
        <>
          <ModalAction label="Read it" variant="outline" onPress={read} />
          <ModalAction label="Got it" variant="brand" onPress={close} />
        </>
      }
    />
  );
}
