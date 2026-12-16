// Engagement signals for scoring
// Endpoints used:
// POST /events/:id/view   (auth-gated, idempotent, deduped per user)

import { isViewSource, type ViewSource } from '@/shared/orgInsights';
import { api } from './api';

/**
 * `source` is the "where they found you" hint for the org's Insights tab
 * (LOOP-370 / LOOP-376). Only the FIRST view per user is stored, so it is
 * first touch. Omitted (an entry point that isn't one of the five the design
 * names), the server stores NULL and reports it as Other.
 */
export async function recordView(
  eventId: number,
  token?: string | null,
  source?: ViewSource,
): Promise<void> {
  if (!token) return;
  try {
    await api.post(`/events/${eventId}/view`, { token, body: source ? { source } : undefined });
  } catch {
    // ignore failures
  }
}

/**
 * The event detail route carrying its view source as `?src=` (LOOP-376).
 *
 * A query param rather than router state because the shared link has to carry
 * it too: a deep link from outside the app arrives with nothing but its URL,
 * so shareEvent bakes `src=shared_link` into the URL it hands out, and every
 * in-app entry point uses the same channel. app/(tabs)/(home,explore,orgs,profile)/event/[id] reads it back with
 * viewSourceParam and passes it to recordView.
 */
export function eventHref(eventId: number, source?: ViewSource): string {
  return source ? `/event/${eventId}?src=${source}` : `/event/${eventId}`;
}

/** The `src` route param as a ViewSource, or undefined when absent / unknown. */
export function viewSourceParam(value: string | string[] | undefined): ViewSource | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  return isViewSource(raw) ? raw : undefined;
}
