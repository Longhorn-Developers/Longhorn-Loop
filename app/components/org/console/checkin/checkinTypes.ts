// Response shapes and copy helpers for Live Check-in (LOOP-366), read off
// server/src/routes/attendance.worker.ts (LOOP-363).

import { formatClock, parseServerDate } from '@/app/components/org/console/eventTiming';
import { normalizeYear } from '@/app/lib/yearOptions';
import type { CheckinMethod } from '@/shared/checkin';

export interface CheckinWindow {
  /** ISO, or null for an event with no start time (no window at all). */
  opens_at: string | null;
  closes_at: string | null;
  /** False while paused (LOOP-363 door controls). */
  is_open: boolean;
  /** Officer pressed Pause; scans get 409 CHECKIN_PAUSED until Resume. */
  paused?: boolean;
  paused_at?: string | null;
}

export interface RosterUser {
  id: number;
  first_name: string;
  last_name: string;
  email: string;
  /**
   * users.year_classification and the FIRST of user_majors, as every
   * attendance route returns them (presentUser in attendance.worker.ts).
   * Optional and nullable: onboarding lets people skip both.
   */
  year_classification?: string | null;
  major?: string | null;
}

export interface RosterRow {
  user: RosterUser;
  rsvp_status: 'going' | 'maybe' | null;
  checked_in: boolean;
  method: CheckinMethod | null;
  checked_in_at: string | null;
  checked_in_by: number | null;
}

/** GET /events/:id/attendance. */
export interface AttendanceResponse {
  event: {
    id: number;
    title: string;
    start_datetime: string | null;
    end_datetime: string | null;
    capacity: number | null;
    status: string | null;
  };
  window: CheckinWindow;
  counts: {
    going: number;
    maybe: number;
    checked_in: number;
    walk_ins: number;
    /** Percent of Going RSVPs checked in, one decimal; null with no Going RSVPs. */
    show_rate: number | null;
  };
  attendees: RosterRow[];
}

/** GET /events/:id/checkin-qr. */
export interface CheckinQrResponse {
  event_id: number;
  token: string;
  deep_link: string;
  expires_at: string;
  refresh_in_ms: number;
  window: CheckinWindow;
}

/** GET /events/:id/attendance/search. */
export interface WalkInSearchResponse {
  users: (RosterUser & { rsvp_status: string | null; checked_in: boolean })[];
}

/**
 * "Opens 5:30 · closes 7:00 PM" — the frame drops the first AM/PM when both
 * ends share it, so the line fits the QR row beside its pill.
 */
export function windowLine(window: CheckinWindow | undefined): string {
  const opens = parseServerDate(window?.opens_at);
  const closes = parseServerDate(window?.closes_at);
  if (!opens || !closes) return 'Set a start time to open check-in';
  const open = formatClock(opens);
  const close = formatClock(closes);
  const sameHalf = open.slice(-2) === close.slice(-2);
  return `Opens ${sameHalf ? open.slice(0, -3) : open} · closes ${close}`;
}

/** The card's eyebrow: LIVE while the door is open, else why it isn't. */
export function windowState(window: CheckinWindow | undefined, now: Date): string {
  if (!window) return 'CHECK-IN';
  if (window.is_open) return 'CHECK-IN · LIVE';
  if (window.paused) return 'CHECK-IN · PAUSED';
  const opens = parseServerDate(window.opens_at);
  if (opens && now < opens) return 'CHECK-IN · NOT OPEN YET';
  return 'CHECK-IN · CLOSED';
}

/**
 * "Computer Science · Senior" -- who this person is, for the roster row and
 * the Scan a member result (LOOP-366). Major first, like the frame's
 * "Aerospace '29" and the console's Members list. The class year goes through
 * normalizeYear so a legacy "Freshmen" reads like everyone else's. '' when
 * the person skipped both, so callers can fall back.
 */
export function personLine(user: RosterUser): string {
  return [user.major, normalizeYear(user.year_classification)].filter(Boolean).join(' · ');
}
