// Re-registers this phone on every launch and sign-in (LOOP-341). Renders
// nothing and never prompts.

import { useOnboarding } from '@/app/context/OnboardingContext';
import { registerForPush } from '@/app/lib/push';
import { useEffect } from 'react';

export default function PushRegistration() {
  const { data, onboardingComplete } = useOnboarding();

  // Waits for onboarding: before it finishes there is no user row to attach to.
  useEffect(() => {
    if (data.token && onboardingComplete) void registerForPush(data.token);
  }, [data.token, onboardingComplete]);

  return null;
}
