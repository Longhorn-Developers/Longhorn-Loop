// Opens the right screen when a push notification is tapped (LOOP-346).
// Renders nothing.
//
// The destination is HELD until the app is somewhere signed-in. A tap can
// arrive before the session has been read (the app was closed) or while signed
// out, and navigating then would be undone: index redirects on launch, and
// AuthGate throws signed-out users off protected screens. Once sign-in lands
// inside the app, the held tap opens.

import { useOnboarding } from '@/app/context/OnboardingContext';
import { routeForNotification } from '@/app/lib/notificationRoutes';
import { useOpenInTabs } from '@/app/lib/openInTabs';
import { onPushTap } from '@/app/lib/push';
import { useRouter, useSegments } from 'expo-router';
import { useEffect, useRef, useState } from 'react';

/** Not yet inside the app: the entry screen, signing in, and onboarding. */
const OUTSIDE = new Set([undefined, '(auth)', '(onboarding)']);

export default function PushTaps() {
  const { data, isHydrating, onboardingComplete } = useOnboarding();
  // An object per tap, so tapping the same destination twice opens it twice.
  const [pending, setPending] = useState<{ path: string } | null>(null);
  const opened = useRef<{ path: string } | null>(null);
  const group = useSegments()[0];
  const router = useRouter();
  const openInTabs = useOpenInTabs();

  useEffect(
    () =>
      onPushTap(({ type, eventId, orgId }) => {
        const path = routeForNotification({
          type: String(type),
          eventId: Number(eventId) || null,
          orgId: Number(orgId) || null,
        });
        // With nowhere specific to go, show the list rather than do nothing.
        setPending({ path: path ?? '/notifications' });
      }),
    [],
  );

  const ready = !isHydrating && !!data.token && onboardingComplete && !OUTSIDE.has(group);

  useEffect(() => {
    if (!pending || !ready || opened.current === pending) return;
    opened.current = pending;
    // The list is on the root stack; everything else lives inside a tab.
    if (pending.path === '/notifications') router.navigate('/notifications');
    else openInTabs(pending.path);
  }, [pending, ready, openInTabs, router]);

  return null;
}
