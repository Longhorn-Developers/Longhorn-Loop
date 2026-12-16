// "Add to GCal" on the event detail screen, and the org page's meeting card "Add".
//
// A Google Calendar template link rather than expo-calendar: that library needs
// a native module, a permission prompt and a calendar picker, and the design's
// button is Google-specific anyway. The link opens the user's own calendar
// pre-filled and lets them confirm, so nothing is written without a tap there.

const DEFAULT_DURATION_MS = 60 * 60 * 1000;

// Google caps what it will accept in a template URL and scraped descriptions
// can be whole press releases; an over-long link opens a blank error page.
const MAX_DETAILS_CHARS = 1000;

interface CalendarEvent {
  title: string;
  description: string | null;
  start_datetime: string;
  end_datetime: string | null;
  location_full: string | null;
  location_short: string | null;
  event_url: string | null;
}

/** Google wants UTC as YYYYMMDDTHHMMSSZ, with no separators or milliseconds. */
function toGoogleStamp(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
}

/**
 * The prefilled-event URL, or null if the start time is unusable. With no end
 * time (or one at/before the start) the event is given an hour: Google needs
 * an end, and a zero-length block is nearly invisible on the calendar.
 */
export function googleCalendarUrl(event: CalendarEvent): string | null {
  const start = new Date(event.start_datetime);
  if (Number.isNaN(start.getTime())) return null;

  let end = event.end_datetime ? new Date(event.end_datetime) : null;
  if (!end || Number.isNaN(end.getTime()) || end.getTime() <= start.getTime()) {
    end = new Date(start.getTime() + DEFAULT_DURATION_MS);
  }

  const description = (event.description ?? '').trim().slice(0, MAX_DETAILS_CHARS);
  const details = [description, event.event_url ?? ''].filter(Boolean).join('\n\n');

  // Built by hand: URLSearchParams.toString is not reliably implemented in
  // React Native's polyfill.
  const params: Record<string, string> = {
    action: 'TEMPLATE',
    text: event.title,
    dates: `${toGoogleStamp(start)}/${toGoogleStamp(end)}`,
    details,
    location: event.location_full || event.location_short || '',
  };
  return templateUrl(params);
}

function templateUrl(params: Record<string, string>): string {
  const query = Object.entries(params)
    .filter(([, value]) => value !== '')
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&');
  return `https://calendar.google.com/calendar/render?${query}`;
}

/** The weekday codes RRULE's BYDAY takes, indexed like Date#getDay (0 = Sunday). */
const RRULE_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;

/** Meeting times are Austin wall-clock (shared/orgMeetings.ts). */
const MEETING_TIME_ZONE = 'America/Chicago';

const pad2 = (n: number) => String(n).padStart(2, '0');

/** A FLOATING stamp, YYYYMMDDTHHMMSS with no Z: read in `ctz`, not UTC. */
function floatingStamp(date: Date, hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}T${pad2(h)}${pad2(m)}00`;
}

/**
 * An org's weekly meeting (the org page's meeting card "Add", Figma 10463:39611)
 * as a RECURRING Google Calendar event that starts on the next occurrence.
 *
 * Recurring on purpose: OrgMeetingsSection used to leave "Add" out because a
 * one-off link would put a single Thursday on the calendar and be wrong every
 * week after. Google's template takes `recur` (an RRULE), so the link adds
 * the series the card describes, "Meets Thursdays · 6:00 PM", not one date.
 *
 * Times are sent floating with `ctz=America/Chicago` rather than converted to
 * UTC here: the stored "18:00" means 6 PM in Austin, and letting Google place
 * it keeps it right for a phone set to another zone and across DST changes
 * in the series (a UTC instant would drift an hour at every switch).
 *
 * `nextDate` is the calendar day of the next occurrence (only its Y/M/D are
 * read). A meeting with no end gets an hour, like googleCalendarUrl; an end at
 * or before the start is read as running past midnight.
 */
export function googleCalendarWeeklyUrl(meeting: {
  title: string;
  day_of_week: number;
  start_time: string;
  end_time: string | null;
  location: string | null;
  notes: string | null;
  nextDate: Date;
}): string | null {
  const day = RRULE_DAYS[meeting.day_of_week];
  if (!day || !/^\d{2}:\d{2}$/.test(meeting.start_time)) return null;

  const startDay = new Date(meeting.nextDate);
  const [sh, sm] = meeting.start_time.split(':').map(Number);
  let endTime =
    meeting.end_time && /^\d{2}:\d{2}$/.test(meeting.end_time) ? meeting.end_time : null;
  if (!endTime) {
    const minutes = (sh * 60 + sm + DEFAULT_DURATION_MS / 60_000) % (24 * 60);
    endTime = `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;
  }
  const [eh, em] = endTime.split(':').map(Number);
  const endDay = new Date(startDay);
  if (eh * 60 + em <= sh * 60 + sm) endDay.setDate(endDay.getDate() + 1);

  return templateUrl({
    action: 'TEMPLATE',
    text: meeting.title,
    dates: `${floatingStamp(startDay, meeting.start_time)}/${floatingStamp(endDay, endTime)}`,
    ctz: MEETING_TIME_ZONE,
    recur: `RRULE:FREQ=WEEKLY;BYDAY=${day}`,
    details: (meeting.notes ?? '').trim().slice(0, MAX_DETAILS_CHARS),
    location: meeting.location ?? '',
  });
}
