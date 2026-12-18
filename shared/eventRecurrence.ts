/**
 * Event series (LOOP-398): turning "Weekly on Tue, Thu, 12 times" into the
 * concrete list of dates the create wizard shows and LOOP-399 posts.
 *
 * Shared, and dependency-free, because both sides need the same answer: the
 * wizard's "Dates in this series · 12 events" list is a promise about exactly
 * which events will be created, and if the Worker ever expands a rule itself
 * it must not land on a different set of days.
 *
 * EVERYTHING IS AUSTIN WALL-CLOCK. "6:00 PM on Tuesdays" is 6 PM in
 * America/Chicago on every date, including the Tuesday after the clocks
 * change. Repeating a UTC instant every 7 days (the obvious implementation)
 * would move the event to 5 PM or 7 PM for half the semester. So a rule is
 * expanded over civil dates (YYYY-MM-DD, pure calendar arithmetic, no zone),
 * and only then is each date + time of day converted to an instant.
 *
 * WHY NOT Intl. The zone conversion below implements the US DST rule directly
 * (second Sunday of March to first Sunday of November, 2:00 local, in force
 * since 2007) instead of asking Intl.DateTimeFormat for the offset the way
 * server/src/lib/eventDatetime.ts does. Hermes' Intl time-zone support has
 * varied by platform and release, and this code feeds what gets posted: a
 * silent fallback to the device zone would shift every occurrence for a
 * student who is not in Austin. The rule is twenty lines and the tests check
 * it against Node's full ICU across several years.
 *
 * THE CAP. A series is at most MAX_SERIES_OCCURRENCES events. See there.
 */

/** The zone every event time is entered and shown in. */
export const EVENT_TIME_ZONE = 'America/Chicago';

/**
 * The most events one series can create: 52.
 *
 * A year of weekly meetings is the longest series a student org plausibly
 * runs, and "Ends: Never" needs SOME stopping point -- a daily rule with no
 * end is otherwise infinite. It also bounds the write LOOP-399 makes: every
 * occurrence is its own events row with its own tags and benefits, and 52 rows
 * keeps one series inside a single D1 batch rather than a write the Worker can
 * time out halfway through, leaving half a semester posted.
 *
 * Applied after exclusions and added dates too, so "Add a date" cannot be used
 * to walk past it one event at a time.
 */
export const MAX_SERIES_OCCURRENCES = 52;

/** The largest "Repeat every N" the stepper offers. */
export const MAX_REPEAT_INTERVAL = 30;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** A calendar date, "YYYY-MM-DD". Lexical order is date order. */
export type DateKey = string;

export interface CivilDate {
  year: number;
  /** 1-12. */
  month: number;
  day: number;
}

export interface WallTime extends CivilDate {
  hour: number;
  minute: number;
  second?: number;
}

// ---------------------------------------------------------------------------
// Civil-date arithmetic. Date.UTC is used purely as a day counter here: no
// zone is involved, so there is no DST to trip over.

const pad = (n: number) => String(n).padStart(2, '0');

export function toDateKey({ year, month, day }: CivilDate): DateKey {
  return `${year}-${pad(month)}-${pad(day)}`;
}

export function parseDateKey(key: string): CivilDate | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return null;
  const date = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
  // Round-trip to reject 2027-02-30 and friends.
  return toDateKey(civilFromDays(daysFromCivil(date))) === key ? date : null;
}

function daysFromCivil({ year, month, day }: CivilDate): number {
  return Math.floor(Date.UTC(year, month - 1, day) / DAY_MS);
}

function civilFromDays(days: number): CivilDate {
  const d = new Date(days * DAY_MS);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function keyDays(key: DateKey): number {
  const date = parseDateKey(key);
  if (!date) throw new Error(`Invalid date key: ${key}`);
  return daysFromCivil(date);
}

export function addDays(key: DateKey, days: number): DateKey {
  return toDateKey(civilFromDays(keyDays(key) + days));
}

/** Whole days from `a` to `b` (negative when b is earlier). */
export function daysBetween(a: DateKey, b: DateKey): number {
  return keyDays(b) - keyDays(a);
}

/** 0 = Sunday ... 6 = Saturday. */
export function weekdayOf(key: DateKey): number {
  return new Date(keyDays(key) * DAY_MS).getUTCDay();
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// ---------------------------------------------------------------------------
// America/Chicago <-> UTC.

/** Day of the month of the nth Sunday (1-based) of a month. */
function nthSunday(year: number, month: number, n: number): number {
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return 1 + ((7 - firstWeekday) % 7) + (n - 1) * 7;
}

/**
 * Chicago's UTC offset in hours at an instant: -5 (CDT) or -6 (CST).
 *
 * DST starts at 2:00 CST on the second Sunday of March (08:00 UTC) and ends at
 * 2:00 CDT on the first Sunday of November (07:00 UTC). Both edges fall well
 * inside one UTC year, so the instant's UTC year picks the right pair.
 */
export function chicagoOffsetHours(ms: number): -5 | -6 {
  const year = new Date(ms).getUTCFullYear();
  const start = Date.UTC(year, 2, nthSunday(year, 3, 2), 8);
  const end = Date.UTC(year, 10, nthSunday(year, 11, 1), 7);
  return ms >= start && ms < end ? -5 : -6;
}

/** The Austin wall clock at an instant. */
export function wallFromMs(ms: number): WallTime {
  const d = new Date(ms + chicagoOffsetHours(ms) * HOUR_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
  };
}

/**
 * The instant an Austin wall-clock time names.
 *
 * Two hours a year are awkward, and both are resolved the way calendar apps
 * resolve them:
 *  - 1:00-1:59 on the November Sunday happens twice. The first (CDT) wins.
 *  - 2:00-2:59 on the March Sunday never happens. It is read at the CST offset,
 *    which lands an hour later on the real clock (2:30 -> 3:30 CDT), rather
 *    than throwing for an event someone set at 2:30 AM.
 */
export function msFromWall(w: WallTime): number {
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second ?? 0);
  const daylight = asUtc + 5 * HOUR_MS;
  if (chicagoOffsetHours(daylight) === -5) return daylight;
  return asUtc + 6 * HOUR_MS;
}

export function wallFromIso(iso: string): WallTime | null {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : wallFromMs(ms);
}

export function isoFromWall(w: WallTime): string {
  return new Date(msFromWall(w)).toISOString();
}

/** The Austin calendar date an instant falls on. */
export function dateKeyFromIso(iso: string): DateKey | null {
  const w = wallFromIso(iso);
  return w ? toDateKey(w) : null;
}

/**
 * Keep `iso`'s Austin time of day, move it to the Austin date of `picked`.
 *
 * `picked` comes from a native picker opened with timeZoneName =
 * EVENT_TIME_ZONE, so its Austin wall clock is what the person chose -- which
 * is why it is read through wallFromMs and not Date#getDate (the device zone).
 */
export function withAustinDate(iso: string, picked: Date): string {
  const base = wallFromIso(iso);
  const day = wallFromMs(picked.getTime());
  if (!base) return isoFromWall({ ...day, hour: 9, minute: 0, second: 0 });
  return isoFromWall({ ...base, year: day.year, month: day.month, day: day.day, second: 0 });
}

/** Keep `iso`'s Austin date, set its Austin time of day from `picked`. */
export function withAustinTime(iso: string, picked: Date): string {
  const base = wallFromIso(iso) ?? wallFromMs(picked.getTime());
  const time = wallFromMs(picked.getTime());
  return isoFromWall({ ...base, hour: time.hour, minute: time.minute, second: 0 });
}

// ---------------------------------------------------------------------------
// Rules.

export type RepeatFrequency = 'daily' | 'weekly' | 'monthly';

export type RepeatEnd =
  | { kind: 'never' }
  /** Inclusive: an event ON this date is part of the series. */
  | { kind: 'until'; date: DateKey }
  | { kind: 'count'; count: number };

export interface RepeatRule {
  frequency: RepeatFrequency;
  /** Every N days / weeks / months. 1-MAX_REPEAT_INTERVAL. */
  interval: number;
  /**
   * Weekly only: 0 = Sunday ... 6 = Saturday. Empty means the start date's own
   * weekday, so a rule is never "weekly on no days".
   */
  weekdays: number[];
  end: RepeatEnd;
}

function clampInt(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/**
 * The dates a rule produces, starting from (and never before) `anchor`.
 *
 * Weekly rules run on whole weeks counted from the anchor's week (Sunday
 * first), so "every 2 weeks on Tue, Thu" starting on a Thursday is that
 * Thursday, then the Tuesday and Thursday two weeks on. If the anchor's own
 * weekday is not one of the chosen days the series starts on the next one
 * that is -- the wizard preselects the start date's weekday, so that only
 * happens when someone deliberately unticks it.
 *
 * Monthly rules repeat the anchor's day of the month and SKIP months that do
 * not have it (a series on the 31st has no February event), as RFC 5545 and
 * every major calendar do, rather than drifting to the 28th and staying there.
 *
 * `count` counts the rule's own dates, before any are excluded, as RFC 5545's
 * COUNT does: removing one event from a 12-event series leaves 11, rather
 * than quietly appending a 13th week the officer never asked for.
 */
export function ruleDates(anchor: DateKey, rule: RepeatRule): DateKey[] {
  const interval = clampInt(rule.interval, 1, MAX_REPEAT_INTERVAL);
  const limit =
    rule.end.kind === 'count'
      ? clampInt(rule.end.count, 1, MAX_SERIES_OCCURRENCES)
      : MAX_SERIES_OCCURRENCES;
  const until = rule.end.kind === 'until' ? rule.end.date : null;
  if (until !== null && until < anchor) return [anchor];

  const out: DateKey[] = [];
  const push = (d: DateKey): boolean => {
    if (until !== null && d > until) return false;
    out.push(d);
    return out.length < limit;
  };

  if (rule.frequency === 'daily') {
    for (let k = 0; push(addDays(anchor, k * interval)); k++);
    return out;
  }

  if (rule.frequency === 'weekly') {
    const chosen = [...new Set(rule.weekdays.filter((d) => d >= 0 && d <= 6))].sort(
      (a, b) => a - b,
    );
    const days = chosen.length > 0 ? chosen : [weekdayOf(anchor)];
    const weekStart = addDays(anchor, -weekdayOf(anchor));
    for (let week = 0; ; week += interval) {
      for (const wd of days) {
        const d = addDays(weekStart, week * 7 + wd);
        if (d < anchor) continue;
        if (!push(d)) return out;
      }
    }
  }

  // Monthly. Months without the anchor's day are skipped, so `limit` dates can
  // take many more than `limit` steps: a 31st exists in only 7 months of 12,
  // and a Feb 29 rule every 12 months hits once in 4 steps (once in 8 across a
  // century year like 2100). The loop therefore ends on `limit` or `until`,
  // and the step ceiling below is only a backstop against a rule that can
  // never produce a date. It used to be `(limit + 12) * interval` MONTHS,
  // which ran out first: "Monthly on the 31st, 20 times" made 19 events and
  // "Ends: Never" made 37 instead of the 52 cap (LOOP-398 review). 8 steps per
  // date covers the worst case above, and 416 iterations of integer math is
  // nothing.
  const start = parseDateKey(anchor)!;
  const maxSteps = limit * 8 + 12;
  for (let step = 0, k = 0; step < maxSteps; step++, k += interval) {
    const monthIndex = start.month - 1 + k;
    const year = start.year + Math.floor(monthIndex / 12);
    const month = (monthIndex % 12) + 1;
    if (start.day > daysInMonth(year, month)) continue;
    if (!push(toDateKey({ year, month, day: start.day }))) return out;
  }
  return out;
}

export interface ScheduleInput {
  /** The first occurrence's start; its Austin time of day is every occurrence's. */
  startIso: string;
  /** The first occurrence's end. Null or before the start means a 1 hour event. */
  endIso: string | null;
  allDay: boolean;
  repeat: RepeatRule | null;
  /** "Select multiple dates": explicit dates, used when there is no rule. */
  pickedDates: DateKey[];
  /** Rule dates removed from the series with the row's X. */
  excludedDates: DateKey[];
  /** Dates added to a rule's series with "Add a date". */
  addedDates: DateKey[];
}

export interface Occurrence {
  date: DateKey;
  /** Stored format: Date#toISOString(), UTC (see server/src/lib/eventDatetime.ts). */
  startIso: string;
  endIso: string;
}

/** Whether a schedule describes more than its start date (a rule or picked dates). */
export function isSeries(input: Pick<ScheduleInput, 'repeat' | 'pickedDates'>): boolean {
  return input.repeat !== null || input.pickedDates.length > 0;
}

/**
 * Every event a schedule creates, in date order, at most MAX_SERIES_OCCURRENCES.
 *
 * Each occurrence keeps the first one's Austin start time, and its end keeps
 * the same Austin end time the same number of days later -- so a 6-7 PM event
 * is 6-7 PM on both sides of a DST change, and an overnight 10 PM-1 AM event
 * stays overnight.
 *
 * An all-day occurrence runs from Austin midnight to 23:59:59 on its last day:
 * the convention server/src/lib/eventDatetime.ts stores scraped all-day events
 * in, so the two kinds sort and expire alike.
 */
export function expandSchedule(input: ScheduleInput): Occurrence[] {
  const startWall = wallFromIso(input.startIso);
  if (!startWall) return [];
  const anchor = toDateKey(startWall);

  const startMs = msFromWall(startWall);
  const endParsed = input.endIso ? Date.parse(input.endIso) : NaN;
  const endMs = Number.isNaN(endParsed) || endParsed < startMs ? startMs + HOUR_MS : endParsed;
  const endWall = wallFromMs(endMs);
  const endDayOffset = Math.max(0, daysBetween(anchor, toDateKey(endWall)));

  let dates: DateKey[];
  if (input.repeat) {
    dates = ruleDates(anchor, input.repeat);
  } else if (input.pickedDates.length > 0) {
    dates = input.pickedDates.filter((d) => parseDateKey(d) !== null);
  } else {
    dates = [anchor];
  }

  if (isSeries(input)) {
    const excluded = new Set(input.excludedDates);
    dates = dates.filter((d) => !excluded.has(d));
    dates.push(...input.addedDates.filter((d) => parseDateKey(d) !== null && !excluded.has(d)));
  }
  dates = [...new Set(dates)].sort().slice(0, MAX_SERIES_OCCURRENCES);

  return dates.map((date) => {
    const day = parseDateKey(date)!;
    const last = parseDateKey(addDays(date, endDayOffset))!;
    if (input.allDay) {
      return {
        date,
        startIso: isoFromWall({ ...day, hour: 0, minute: 0, second: 0 }),
        endIso: isoFromWall({ ...last, hour: 23, minute: 59, second: 59 }),
      };
    }
    return {
      date,
      startIso: isoFromWall({ ...day, hour: startWall.hour, minute: startWall.minute, second: 0 }),
      endIso: isoFromWall({ ...last, hour: endWall.hour, minute: endWall.minute, second: 0 }),
    };
  });
}

// ---------------------------------------------------------------------------
// Words. Every string the "When is it?" step and its two sheets print about a
// schedule, so the subtitle, the Repeat row and the sheet summary cannot
// describe the same rule three different ways.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const WEEKDAY_LONG = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];
/** The single letters on the weekday chips and the calendar header. */
export const WEEKDAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

/** "a", "a and b", "a, b and c". */
export function joinWords(words: string[]): string {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

export function formatMonthYear(year: number, month: number): string {
  return `${MONTHS_LONG[month - 1]} ${year}`;
}

/** "Jan 12". */
export function formatMonthDay(key: DateKey): string {
  const d = parseDateKey(key);
  return d ? `${MONTHS[d.month - 1]} ${d.day}` : '';
}

/** "Tue, Jan 12". */
export function formatDayDate(key: DateKey): string {
  return parseDateKey(key) ? `${WEEKDAY_SHORT[weekdayOf(key)]}, ${formatMonthDay(key)}` : '';
}

/** "Mar 31, 2027". */
export function formatFullDate(key: DateKey): string {
  const d = parseDateKey(key);
  return d ? `${formatMonthDay(key)}, ${d.year}` : '';
}

/**
 * "Jan 12 – Feb 18" or, with `withYear`, "Jan 12 – Feb 18, 2027". A range that
 * crosses New Year names both years, since "Dec 29 – Jan 5, 2027" reads as
 * if December were 2027 too.
 */
export function formatDateRange(first: DateKey, last: DateKey, withYear = false): string {
  if (first === last) return withYear ? formatFullDate(first) : formatMonthDay(first);
  const a = parseDateKey(first);
  const b = parseDateKey(last);
  if (!a || !b) return '';
  if (a.year !== b.year) return `${formatFullDate(first)} – ${formatFullDate(last)}`;
  return `${formatMonthDay(first)} – ${withYear ? formatFullDate(last) : formatMonthDay(last)}`;
}

function clock(hour: number, minute: number): { text: string; meridiem: 'AM' | 'PM' } {
  const meridiem = hour >= 12 ? 'PM' : 'AM';
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return { text: `${h}:${pad(minute)}`, meridiem };
}

/** "6:00 PM", in Austin time. */
export function formatAustinTime(iso: string): string {
  const w = wallFromIso(iso);
  if (!w) return '';
  const c = clock(w.hour, w.minute);
  return `${c.text} ${c.meridiem}`;
}

/** "6:00 – 7:00 PM", or "11:00 AM – 1:00 PM" across noon, in Austin time. */
export function formatAustinTimeRange(startIso: string, endIso: string): string {
  const a = wallFromIso(startIso);
  const b = wallFromIso(endIso);
  if (!a || !b) return '';
  const s = clock(a.hour, a.minute);
  const e = clock(b.hour, b.minute);
  return s.meridiem === e.meridiem
    ? `${s.text} – ${e.text} ${e.meridiem}`
    : `${s.text} ${s.meridiem} – ${e.text} ${e.meridiem}`;
}

/** "1 event", "12 events". */
export function formatEventCount(n: number): string {
  return `${n} ${n === 1 ? 'event' : 'events'}`;
}

function ruleDays(rule: RepeatRule, anchor: DateKey): number[] {
  const chosen = [...new Set(rule.weekdays)].sort((a, b) => a - b);
  return chosen.length > 0 ? chosen : [weekdayOf(anchor)];
}

const UNIT = { daily: 'day', weekly: 'week', monthly: 'month' } as const;

/** "day" / "days" etc., for the unit pill next to the stepper. */
export function repeatUnitLabel(frequency: RepeatFrequency, interval: number): string {
  return interval === 1 ? UNIT[frequency] : `${UNIT[frequency]}s`;
}

/**
 * Short form for the Repeat row: "Weekly on Tue, Thu", "Every 2 weeks on Tue",
 * "Daily", "Every 3 days", "Monthly on the 12th".
 */
export function describeRuleShort(rule: RepeatRule, anchor: DateKey): string {
  const n = clampInt(rule.interval, 1, MAX_REPEAT_INTERVAL);
  const every = n === 1 ? null : `Every ${n} ${repeatUnitLabel(rule.frequency, n)}`;
  if (rule.frequency === 'daily') return every ?? 'Daily';
  if (rule.frequency === 'monthly') {
    return `${every ?? 'Monthly'} on the ${ordinal(parseDateKey(anchor)?.day ?? 1)}`;
  }
  const days = ruleDays(rule, anchor).map((d) => WEEKDAY_SHORT[d]);
  return `${every ?? 'Weekly'} on ${days.join(', ')}`;
}

/** Sentence form for the step subtitle: "Weekly on Tuesday and Thursday." */
export function describeRuleSentence(rule: RepeatRule, anchor: DateKey): string {
  if (rule.frequency !== 'weekly') return `${describeRuleShort(rule, anchor)}.`;
  const n = clampInt(rule.interval, 1, MAX_REPEAT_INTERVAL);
  const days = joinWords(ruleDays(rule, anchor).map((d) => WEEKDAY_LONG[d]));
  return `${n === 1 ? 'Weekly' : `Every ${n} weeks`} on ${days}.`;
}

/**
 * The pattern half of the sheet summary, after the count:
 * "Tuesdays and Thursdays", "Every 2 weeks on Tuesday", "Every day".
 */
export function describeRulePattern(rule: RepeatRule, anchor: DateKey): string {
  const n = clampInt(rule.interval, 1, MAX_REPEAT_INTERVAL);
  if (rule.frequency === 'weekly') {
    const days = ruleDays(rule, anchor);
    if (n === 1) return joinWords(days.map((d) => `${WEEKDAY_LONG[d]}s`));
    return `Every ${n} weeks on ${joinWords(days.map((d) => WEEKDAY_LONG[d]))}`;
  }
  if (rule.frequency === 'daily' && n === 1) return 'Every day';
  return describeRuleShort(rule, anchor);
}

// ---------------------------------------------------------------------------
// Words for an expanded schedule (LOOP-399). "Review & post" and "Posted"
// describe the list of occurrences the wizard is about to create (or just
// did), not the rule -- hand-picked dates have no rule, and a rule with
// removed or added dates no longer says exactly what is in the list.

/** The distinct weekdays a set of dates falls on, Sunday first. */
export function weekdaysOf(dates: DateKey[]): number[] {
  return [...new Set(dates.filter((d) => parseDateKey(d) !== null).map(weekdayOf))].sort(
    (a, b) => a - b,
  );
}

/**
 * "Tue & Thu", "Mon, Wed & Fri". Ampersands rather than "and": the Figma's
 * When row is a "·"-separated run of fragments, where a full word reads as a
 * sentence starting. Null past three days -- "Mon, Tue, Wed, Thu & Fri" is
 * longer than the date range it sits next to and says less.
 */
export function formatWeekdaysShort(days: number[]): string | null {
  if (days.length === 0 || days.length > 3) return null;
  const names = days.map((d) => WEEKDAY_SHORT[d]);
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`;
}

/**
 * The "When" line on Review & post:
 *   series  "Tue & Thu · 6:00 – 7:00 PM · Jan 12 – Feb 18"
 *   single  "Tue, Jan 12 · 6:00 – 7:00 PM"
 *   long    "Fri, Jan 15, 10:00 PM – Sat, Jan 16, 1:00 AM" (ends another day)
 * All-day events say "All day" where the times would be. Every occurrence of
 * a series shares the first one's Austin times (expandSchedule), so the first
 * speaks for all of them.
 */
export function describeOccurrences(occurrences: Occurrence[], allDay: boolean): string {
  const first = occurrences[0];
  if (!first) return '';
  const firstEnd = dateKeyFromIso(first.endIso) ?? first.date;
  const multiDay = firstEnd !== first.date;

  if (occurrences.length === 1) {
    if (allDay) {
      return multiDay
        ? `${formatDayDate(first.date)} – ${formatDayDate(firstEnd)} · All day`
        : `${formatDayDate(first.date)} · All day`;
    }
    if (multiDay) {
      return `${formatDayDate(first.date)}, ${formatAustinTime(first.startIso)} – ${formatDayDate(
        firstEnd,
      )}, ${formatAustinTime(first.endIso)}`;
    }
    return `${formatDayDate(first.date)} · ${formatAustinTimeRange(first.startIso, first.endIso)}`;
  }

  const last = occurrences[occurrences.length - 1];
  const days = formatWeekdaysShort(weekdaysOf(occurrences.map((o) => o.date)));
  const time = allDay ? 'All day' : formatAustinTimeRange(first.startIso, first.endIso);
  return [days, time, formatDateRange(first.date, last.date)].filter(Boolean).join(' · ');
}
