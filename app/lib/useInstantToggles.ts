// A switch that moves the moment you touch it.
//
// The settings switches are driven by a query cache. Writing the new value into
// that cache is "optimistic", but React Query announces cache changes on a
// later tick, so the switch's `value` prop stayed on the OLD value for a beat
// after the tap — and a native Switch that is told its value is still `false`
// will pause, or flip and snap back, before the new value arrives. That beat is
// the stall.
//
// This keeps the tapped value in plain component state instead, set in the same
// handler as the tap so it lands in the very same render. The cache write and
// the request still happen as before; this only covers the gap until they are
// done, and each value is dropped once its request settles so the switch goes
// back to following the real data.
//
// Call `clear` from the mutation's own `onSettled` (it receives the patch), not
// from a per-call `mutate(…, { onSettled })`: TanStack Query v5 only runs the
// per-call one for the latest mutate(), so a quick second flip would leave the
// first switch stuck on its pending value.

import { useCallback, useState } from 'react';

export function useInstantToggles() {
  const [pending, setPending] = useState<Record<string, boolean>>({});

  /** Show `value` for `key` immediately. */
  const set = useCallback((key: string, value: boolean) => {
    setPending((prev) => ({ ...prev, [key]: value }));
  }, []);

  /** Go back to following the real data for `key` (call when its save settles). */
  const clear = useCallback((key: string) => {
    setPending((prev) => {
      if (!(key in prev)) return prev;
      const { [key]: _dropped, ...rest } = prev;
      return rest;
    });
  }, []);

  return { pending, set, clear };
}
