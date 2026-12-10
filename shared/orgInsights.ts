/**
 * Insights v2 (LOOP-370), shared by the client and the Worker. Frames:
 * Insights tab 10463:37176, Event Insights 10463:41992. Route:
 * GET /orgs/:orgId/analytics in server/src/routes/orgs.worker.ts.
 *
 * Everything here is pure -- dates in, numbers and strings out -- so the
 * period maths and the insight rules are unit-tested without a database
 * (test_org_insights.ts), and the client can label a period the same way the
 * server computed it.
 *
 * TIME ZONE. Periods, buckets and "Thursday evening" are Austin wall-clock
 * (America/Chicago), not the Worker's UTC: an event at 7 PM Thursday is a
 * Friday 00:00 UTC event, and a weekday insight computed in UTC would tell an
 * org that its Friday events do best when it has never held one.
 *
 * Dependency-free so both sides can import it.
 */

// ---------------------------------------------------------------------------
// View sources

/**
 * Where a viewer opened the event from -- the client's hint on
 * POST /events/:id/view { source }. Recorded on the FIRST view only (views are
 * deduped per user), so the breakdown is first touch: how people found the
 * event, not where they came back to it from. A view with no hint (an older
 * client, or a row from before migration 0035) is reported as 'other'.
 */
export const VIEW_SOURCES = [
  'home_spotlight',
  'explore',
  'shared_link',
  'search',
  'org_page',
  'other',
] as const;
export type ViewSource = (typeof VIEW_SOURCES)[number];
export const isViewSource = (v: unknown): v is ViewSource =>
  (VIEW_SOURCES as readonly unknown[]).includes(v);

/** Display labels, for the "Where they found you" rows. */
export const VIEW_SOURCE_LABELS: Record<ViewSource, string> = {
  home_spotlight: 'Home spotlight',
  explore: 'Explore',
  shared_link: 'Shared link',
  search: 'Search',
  org_page: 'Org page',
  other: 'Other',
};

// ---------------------------------------------------------------------------
// Ranges and periods

export const INSIGHT_RANGES = ['week', 'month', 'semester'] as const;
export type InsightRange = (typeof INSIGHT_RANGES)[number];
export const isInsightRange = (v: unknown): v is InsightRange =>
  (INSIGHT_RANGES as readonly unknown[]).includes(v);

/** A calendar date, YYYY-MM-DD, in Austin time. */
export type Ymd = string;

export interface InsightBucket {
  start: Ymd;
  end: Ymd;
}

export interface InsightPeriod {
  range: InsightRange;
  start: Ymd;
  end: Ymd;
  /** Same length as the current period, immediately before it (see periodFor). */
  previous: { start: Ymd; end: Ymd };
  /** Daily for week, weekly (7-day blocks from start) otherwise. */
  buckets: InsightBucket[];
  /** "Fall 2026" for a semester range, else null. */
  label: string | null;
}

const chicagoParts = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  weekday: 'short',
  hourCycle: 'h23',
});

function parts(d: Date) {
  const out: Record<string, string> = {};
  for (const p of chicagoParts.formatToParts(d)) out[p.type] = p.value;
  return out;
}

/** The Austin calendar date of an instant. */
export function chicagoYmd(d: Date): Ymd {
  const p = parts(d);
  return `${p.year}-${p.month}-${p.day}`;
}

/** Austin weekday (0 = Sunday) and hour (0-23) of an instant. */
export function chicagoWeekdayHour(d: Date): { weekday: number; hour: number } {
  const p = parts(d);
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  return { weekday, hour: Number(p.hour) % 24 };
}

/**
 * Minutes Austin is offset from UTC at an instant (-300 in CDT, -360 in CST).
 * The Worker passes this to SQLite's date(x, '<n> minutes') to bucket stored
 * UTC timestamps by Austin day.
 */
export function chicagoOffsetMinutes(d: Date): number {
  const p = parts(d);
  const asUtc = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour) % 24,
    Number(p.minute),
  );
  return Math.round((asUtc - Math.floor(d.getTime() / 60000) * 60000) / 60000);
}

const toUtcDate = (ymd: Ymd) => new Date(`${ymd}T00:00:00Z`);
const fromUtcDate = (d: Date): Ymd => d.toISOString().slice(0, 10);

export function addDays(ymd: Ymd, days: number): Ymd {
  const d = toUtcDate(ymd);
  d.setUTCDate(d.getUTCDate() + days);
  return fromUtcDate(d);
}

export function daysBetween(a: Ymd, b: Ymd): number {
  return Math.round((toUtcDate(b).getTime() - toUtcDate(a).getTime()) / 86400000);
}

/**
 * The UTC instant of Austin midnight starting `ymd`, as an ISO string, for
 * SQL bounds. The offset is read at 06:00 UTC of that date -- just after
 * Austin midnight and before the 2 AM DST switch -- so it is the offset in
 * force at that midnight.
 */
export function chicagoMidnightIso(ymd: Ymd): string {
  const probe = new Date(`${ymd}T06:00:00Z`);
  const offset = chicagoOffsetMinutes(probe);
  return new Date(toUtcDate(ymd).getTime() - offset * 60000).toISOString();
}

type Term = { name: 'Spring' | 'Summer' | 'Fall'; year: number; start: Ymd; end: Ymd };

/**
 * UT's terms as this dashboard counts them (LOOP-370 definition, not the
 * registrar's): Spring Jan 1 - May 31, Summer Jun 1 - Aug 14, Fall Aug 15 -
 * Dec 31. Contiguous on purpose, so every day belongs to exactly one term and
 * winter break counts toward the fall an org is wrapping up.
 */
export function termFor(ymd: Ymd): Term {
  const year = Number(ymd.slice(0, 4));
  const md = ymd.slice(5);
  if (md <= '05-31') return { name: 'Spring', year, start: `${year}-01-01`, end: `${year}-05-31` };
  if (md <= '08-14') return { name: 'Summer', year, start: `${year}-06-01`, end: `${year}-08-14` };
  return { name: 'Fall', year, start: `${year}-08-15`, end: `${year}-12-31` };
}

/**
 * The term a semester is compared against. Fall and Spring compare with each
 * other, skipping Summer: almost no org runs a summer programme, so "Fall vs
 * Summer" would read +900% every year and tell an officer nothing. Summer
 * compares with the Spring before it.
 */
export function previousTerm(term: Term): Term {
  if (term.name === 'Fall') return termFor(`${term.year}-03-01`);
  if (term.name === 'Summer') return termFor(`${term.year}-03-01`);
  return termFor(`${term.year - 1}-09-01`);
}

function weeklyBuckets(start: Ymd, end: Ymd): InsightBucket[] {
  const out: InsightBucket[] = [];
  for (let s = start; s <= end; s = addDays(s, 7)) {
    const e = addDays(s, 6);
    out.push({ start: s, end: e < end ? e : end });
  }
  return out;
}

/**
 * The current and previous period for a range, ending today (Austin):
 *   week      the last 7 days including today; daily buckets; previous is
 *             the 7 days before
 *   month     the last 28 days (four whole weeks, so the weekly buckets are
 *             equal); previous is the 28 days before
 *   semester  the current term (termFor) up to today; weekly buckets from
 *             the term's first day; previous is the same number of days
 *             from the start of the comparison term (previousTerm), so week
 *             6 of fall is compared with week 6 of spring, not all of it
 */
export function periodFor(range: InsightRange, now: Date): InsightPeriod {
  const today = chicagoYmd(now);
  if (range === 'week') {
    const start = addDays(today, -6);
    const buckets = Array.from({ length: 7 }, (_, i) => {
      const d = addDays(start, i);
      return { start: d, end: d };
    });
    return {
      range,
      start,
      end: today,
      previous: { start: addDays(start, -7), end: addDays(start, -1) },
      buckets,
      label: null,
    };
  }
  if (range === 'month') {
    const start = addDays(today, -27);
    return {
      range,
      start,
      end: today,
      previous: { start: addDays(start, -28), end: addDays(start, -1) },
      buckets: weeklyBuckets(start, today),
      label: null,
    };
  }
  const term = termFor(today);
  const prev = previousTerm(term);
  const elapsed = daysBetween(term.start, today);
  const prevEndCandidate = addDays(prev.start, elapsed);
  return {
    range,
    start: term.start,
    end: today,
    previous: {
      start: prev.start,
      end: prevEndCandidate < prev.end ? prevEndCandidate : prev.end,
    },
    buckets: weeklyBuckets(term.start, today),
    label: `${term.name} ${term.year}`,
  };
}

/**
 * Percent change, one decimal. Null when there is nothing to compare with
 * (previous 0): "+inf%" is not a number an officer can use, and the client
 * shows "New" instead.
 */
export function percentChange(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return Number((((current - previous) / previous) * 100).toFixed(1));
}

// ---------------------------------------------------------------------------
// Class year

export const CLASS_YEARS = ['Freshman', 'Sophomore', 'Junior', 'Senior', 'Graduate'] as const;
export type ClassYear = (typeof CLASS_YEARS)[number] | 'Unknown';

/**
 * A stored year_classification as one of CLASS_YEARS, or 'Unknown'. Mirrors
 * app/lib/yearOptions.ts's legacy plurals ("Freshmen") without importing it.
 */
export function normalizeClassYear(stored: string | null | undefined): ClassYear {
  const v = (stored ?? '').trim().toLowerCase();
  if (!v) return 'Unknown';
  if (v.startsWith('fresh')) return 'Freshman';
  if (v.startsWith('soph')) return 'Sophomore';
  if (v.startsWith('jun')) return 'Junior';
  if (v.startsWith('sen')) return 'Senior';
  if (v.startsWith('grad') || v === 'masters' || v === 'phd') return 'Graduate';
  return 'Unknown';
}

// ---------------------------------------------------------------------------
// Rule-based insight cards

export type InsightCard = {
  id: 'best_time' | 'low_conversion';
  tone: 'positive' | 'warning';
  title: string;
  body: string;
  event_id: number | null;
};

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const TIME_BLOCKS = ['morning', 'afternoon', 'evening'] as const;
export type TimeBlock = (typeof TIME_BLOCKS)[number];

/** Before noon, noon to 5 PM, 5 PM on. */
export const timeBlockFor = (hour: number): TimeBlock =>
  hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening';

export type InsightEvent = {
  id: number;
  title: string;
  start_datetime: string | null;
  view_count: number;
  rsvp_count: number;
};

/** Minimum past events before a best/worst time is claimed. */
export const BEST_TIME_MIN_EVENTS = 4;

/**
 * Best weekday + time-of-day slot vs worst, by average RSVPs (going). Needs
 * BEST_TIME_MIN_EVENTS events in at least two slots, and a best slot that
 * actually beats the worst -- three events all at "Tuesday evening" is not a
 * comparison, and neither is two slots that tie.
 */
export function bestTimeInsight(events: readonly InsightEvent[]): InsightCard | null {
  const slots = new Map<string, { weekday: number; block: TimeBlock; total: number; n: number }>();
  let counted = 0;
  for (const e of events) {
    if (!e.start_datetime) continue;
    const d = new Date(e.start_datetime);
    if (Number.isNaN(d.getTime())) continue;
    const { weekday, hour } = chicagoWeekdayHour(d);
    const block = timeBlockFor(hour);
    const key = `${weekday}:${block}`;
    const slot = slots.get(key) ?? { weekday, block, total: 0, n: 0 };
    slot.total += Number(e.rsvp_count) || 0;
    slot.n += 1;
    slots.set(key, slot);
    counted += 1;
  }
  if (counted < BEST_TIME_MIN_EVENTS || slots.size < 2) return null;

  const ranked = [...slots.values()]
    .map((s) => ({ ...s, avg: s.total / s.n }))
    // Ties broken by more events, then calendar order, so the card is stable.
    .sort((a, b) => b.avg - a.avg || b.n - a.n || a.weekday - b.weekday);
  const best = ranked[0];
  const worst = ranked[ranked.length - 1];
  if (best.avg <= worst.avg) return null;

  const name = (s: { weekday: number; block: TimeBlock }) => `${WEEKDAYS[s.weekday]} ${s.block}`;
  const round = (n: number) => Math.round(n * 10) / 10;
  const ratio = worst.avg > 0 ? best.avg / worst.avg : null;
  const comparison =
    ratio !== null && ratio >= 1.5
      ? `${round(ratio)}x your ${name(worst)} events (${round(worst.avg)})`
      : `vs ${round(worst.avg)} for your ${name(worst)} events`;
  return {
    id: 'best_time',
    tone: 'positive',
    title: `${name(best)}s work best`,
    body: `Your ${name(best)} events average ${round(best.avg)} RSVPs, ${comparison}.`,
    event_id: null,
  };
}

/** Views below which an event's RSVP rate is too noisy to judge. */
export const LOW_CONVERSION_MIN_VIEWS = 20;
/** Events needed (each with enough views) before there is a median to compare to. */
export const LOW_CONVERSION_MIN_EVENTS = 3;

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/**
 * High views, low RSVPs: events whose RSVP rate (going / views) is under half
 * the org's median, among events with at least LOW_CONVERSION_MIN_VIEWS views.
 * Worst first, at most `limit`. People are finding these and not committing,
 * which is usually the details (time, place, a missing description), not
 * reach.
 */
export function lowConversionInsights(events: readonly InsightEvent[], limit = 3): InsightCard[] {
  const judged = events
    .filter((e) => Number(e.view_count) >= LOW_CONVERSION_MIN_VIEWS)
    .map((e) => ({ e, rate: Number(e.rsvp_count) / Number(e.view_count) }));
  if (judged.length < LOW_CONVERSION_MIN_EVENTS) return [];
  const typical = median(judged.map((j) => j.rate));
  if (typical <= 0) return [];

  const pct = (r: number) => `${Math.round(r * 100)}%`;
  return judged
    .filter((j) => j.rate < typical / 2)
    .sort((a, b) => a.rate - b.rate || b.e.view_count - a.e.view_count)
    .slice(0, limit)
    .map(({ e, rate }) => ({
      id: 'low_conversion' as const,
      tone: 'warning' as const,
      title: 'Lots of views, few RSVPs',
      body:
        `${pct(rate)} of the ${e.view_count} people who viewed "${e.title}" RSVP'd, ` +
        `under half your usual ${pct(typical)}.`,
      event_id: e.id,
    }));
}
