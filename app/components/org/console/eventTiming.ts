// Date wording for the org console (LOOP-361 / LOOP-365).
//
// The frames phrase time relative to now — "TONIGHT · 6:00 PM", "Starts in
// 2h 14m", "In 4 days", "edited yesterday" — which no existing helper does:
// formatEventDate in EventCard prints an absolute "Fri, 2/26 • 4:00 PM" and
// is right for the feed, where an event is a listing, not a countdown. These
// are pure functions of (iso, now) so a render and its test agree on "now".

/**
 * Parse a date the Worker sent.
 *
 * Event datetimes arrive as ISO strings, but `updated_at` is SQLite's
 * datetime('now') — "2026-12-09 18:04:11", UTC with no zone marker. Handed to
 * `new Date()` as-is, Hermes reads that as LOCAL time and every "edited 2h
 * ago" in Austin is six hours off. So a bare SQL timestamp is pinned to UTC.
 */
export function parseServerDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const bareSql = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(value);
  const date = new Date(bareSql ? `${value.replace(' ', 'T')}Z` : value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Whole calendar days from `now` to `date` (0 = today, 1 = tomorrow). */
export function calendarDaysUntil(date: Date, now: Date): number {
  return Math.round((startOfDay(date) - startOfDay(now)) / 86_400_000);
}

/** "6:00 PM". */
export function formatClock(date: Date): string {
  const hours = date.getHours() % 12 || 12;
  const minutes = date.getMinutes().toString().padStart(2, '0');
  return `${hours}:${minutes} ${date.getHours() >= 12 ? 'PM' : 'AM'}`;
}

export const weekdayShort = (date: Date) => WEEKDAYS[date.getDay()];
export const monthShort = (date: Date) => MONTHS[date.getMonth()];

/**
 * Top line of an event's date tile: "MON" inside the coming week, "JAN"
 * beyond it.
 *
 * A weekday alone only identifies a date within the next seven days. Past
 * that, "MON / 14" could be any Monday the 14th, and a reader can't tell
 * whether the event is next week or next month. So from 7 days out (and for
 * past events) the tile switches to the month. 7 days counts as "beyond": a
 * tile reading TUE when today is Tuesday would look like today.
 */
export function dateTileTop(date: Date, now: Date): string {
  const days = calendarDaysUntil(date, now);
  return days >= 0 && days < 7 ? weekdayShort(date) : monthShort(date);
}

/** "Dec 12" — the draft card's scheduled-for line. */
export function monthDay(date: Date): string {
  const month = MONTHS[date.getMonth()];
  return `${month.charAt(0)}${month.slice(1).toLowerCase()} ${date.getDate()}`;
}

/**
 * "Tonight" after 5 PM, "Today" before it. The frame's eyebrow says TONIGHT
 * for a 6 PM meeting; calling a 10 AM workshop "tonight" would be wrong.
 */
function todayWord(start: Date): 'Tonight' | 'Today' {
  return start.getHours() >= 17 ? 'Tonight' : 'Today';
}

/**
 * The Overview card's eyebrow: "TONIGHT · 6:00 PM", "TOMORROW · 6:30 PM",
 * "THU, DEC 10 · 6:30 PM".
 */
export function eventEyebrow(start: Date, now: Date): string {
  const days = calendarDaysUntil(start, now);
  const day =
    days <= 0
      ? todayWord(start).toUpperCase()
      : days === 1
        ? 'TOMORROW'
        : `${weekdayShort(start)}, ${monthShort(start)} ${start.getDate()}`;
  return `${day} · ${formatClock(start)}`;
}

/**
 * The Overview card's countdown pill: "Starts in 2h 14m", "Starts in 3 days",
 * "Happening now". Hours-and-minutes only inside a day — "Starts in 74h" is
 * arithmetic the reader has to redo.
 */
export function countdown(start: Date, end: Date | null, now: Date): string {
  const ms = start.getTime() - now.getTime();
  if (ms <= 0) {
    const over = end ? end.getTime() <= now.getTime() : false;
    return over ? 'Ended' : 'Happening now';
  }
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `Starts in ${Math.max(minutes, 1)}m`;
  if (minutes < 24 * 60) return `Starts in ${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  const days = calendarDaysUntil(start, now);
  return days === 1 ? 'Starts tomorrow' : `Starts in ${days} days`;
}

/**
 * Whether an upcoming event is "tonight-ish": same calendar day, or already
 * running. Drives the orange date tile, the solid pill and the Open check-in
 * button on the Events tab, which the frame gives only to the event that is
 * about to happen.
 */
export function isToday(start: Date, now: Date): boolean {
  return calendarDaysUntil(start, now) <= 0;
}

/** The Events tab's relative pill: "Tonight · 6:00 PM", "Tomorrow", "In 4 days", "In 2 weeks". */
export function relativePill(start: Date, now: Date): string {
  const days = calendarDaysUntil(start, now);
  if (days <= 0) return `${todayWord(start)} · ${formatClock(start)}`;
  if (days === 1) return 'Tomorrow';
  if (days < 14) return `In ${days} days`;
  if (days < 60) return `In ${Math.round(days / 7)} weeks`;
  return `In ${Math.round(days / 30)} months`;
}

/** "just now", "2h ago", "yesterday", "3 days ago", "Nov 21". */
export function editedAgo(date: Date, now: Date): string {
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const days = calendarDaysUntil(now, date);
  if (days === 0) return `${Math.floor(minutes / 60)}h ago`;
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return monthDay(date);
}

/** "since yesterday", "since 2h ago" — the Needs attention row's oldest-waiting line. */
export function waitingSince(date: Date, now: Date): string {
  const ago = editedAgo(date, now);
  return ago === 'just now' ? 'just now' : `since ${ago}`;
}
