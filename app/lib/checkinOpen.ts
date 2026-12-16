// "Is the door open right now?" for the member-facing check-in entry points
// (LOOP-340 / LOOP-366): My Orgs' Up next card and the event page, which both
// swap in "Check in" and "Show my check-in pass" while an event's window is
// open. Moved out of MyOrgsPanel when the event page started needing the same
// rule, so the two can't drift apart.

import { useEffect, useState } from 'react';

/** The door window as the server resolves it (lib/checkinToken.ts checkinWindow). */
export interface MemberCheckinWindow {
  opens_at: string | null;
  closes_at: string | null;
  is_open: boolean;
  paused: boolean;
}

/**
 * Re-decided from the window's times on the client clock rather than trusting
 * the cached is_open, which was true or false when the row was fetched. Paused
 * reads closed: POST /checkin refuses a scan while paused, so offering the
 * button would only send them to an error.
 */
export function checkinOpenNow(w: MemberCheckinWindow | null | undefined, nowMs: number): boolean {
  if (!w || w.paused || !w.opens_at || !w.closes_at) return false;
  return nowMs >= Date.parse(w.opens_at) && nowMs < Date.parse(w.closes_at);
}

/**
 * Date.now(), re-read every 30s. The door opens on a schedule while a screen
 * may sit open, and a cached query will not refetch on its own to notice; a
 * 30s tick costs one re-render of the one component that reads it.
 */
export function useTickingNow(): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  return nowMs;
}
