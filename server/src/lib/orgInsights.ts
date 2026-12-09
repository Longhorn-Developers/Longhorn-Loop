// Insights v2 (LOOP-370): the new half of GET /orgs/:orgId/analytics. The
// route (orgs.worker.ts) keeps its original `weekly` and `events` fields for
// clients that predate this and spreads computeInsights() over them.
//
// The pure parts -- periods, buckets, class-year normalisation, the insight
// rules -- live in shared/orgInsights.ts and are unit-tested there. This file
// is the SQL around them.
//
// TIMESTAMPS COME IN TWO SHAPES. event_views / event_rsvps / saved_events
// default to datetime('now') ("YYYY-MM-DD HH:MM:SS"); event_attendance and
// newer tables use ISO with a T and a Z. Compared as strings the two disagree
// on the same day (' ' sorts before 'T'), so every bound here goes through
// datetime() on both sides, which reads either shape.
//
// AUSTIN DAYS. Activity is bucketed by Austin calendar day with SQLite's
// date(x, '<offset> minutes'), the offset taken at request time. Across a DST
// change that puts at most an hour of activity on a neighbouring day for the
// part of a semester on the other side of it -- invisible on a weekly bar,
// and not worth a per-row time-zone conversion D1 can't do.

import { collegeForMajor, MAJOR_COLLEGES, OTHER_COLLEGE_ID } from '../../../shared/majorColleges';
import {
  addDays,
  bestTimeInsight,
  CLASS_YEARS,
  chicagoMidnightIso,
  chicagoOffsetMinutes,
  isViewSource,
  lowConversionInsights,
  normalizeClassYear,
  percentChange,
  periodFor,
  VIEW_SOURCE_LABELS,
  VIEW_SOURCES,
  type ClassYear,
  type InsightEvent,
  type InsightRange,
  type ViewSource,
} from '../../../shared/orgInsights';
import { SQL_NOW_ISO } from './eventDatetime';
import { NOT_DRAFT_CONDITION } from './eventVisibility';

type Totals = { views: number; rsvps: number; saves: number; checkins: number };
const KIND_TO_TOTAL: Record<string, keyof Totals> = {
  view: 'views',
  rsvp: 'rsvps',
  save: 'saves',
  checkin: 'checkins',
};
const zero = (): Totals => ({ views: 0, rsvps: 0, saves: 0, checkins: 0 });

/** One decimal percent, 0 for an empty denominator (matches conversion_rate). */
export const rate = (num: number, den: number): number =>
  den > 0 ? Number(((num / den) * 100).toFixed(1)) : 0;

/**
 * Per-event funnel: viewed -> RSVP'd (% of views) -> showed up (% of RSVPs,
 * from event_attendance) plus saves. Walk-ins count as showed up even though
 * they never RSVP'd, so show_rate can pass 100% -- that is a real signal
 * ("people come without RSVPing"), not a bug to clamp.
 */
export function eventFunnel(e: {
  view_count?: unknown;
  rsvp_count?: unknown;
  save_count?: unknown;
  checkin_count?: unknown;
}) {
  const viewed = Number(e.view_count ?? 0);
  const rsvped = Number(e.rsvp_count ?? 0);
  const showed = Number(e.checkin_count ?? 0);
  return {
    viewed,
    rsvped,
    rsvp_rate: rate(rsvped, viewed),
    showed_up: showed,
    show_rate: rate(showed, rsvped),
    saved: Number(e.save_count ?? 0),
  };
}

export async function computeInsights(
  db: D1Database,
  orgId: number,
  eventId: number | null,
  range: InsightRange,
  now: Date = new Date(),
) {
  const period = periodFor(range, now);
  const scope = `e.host_organization_id = ?${eventId !== null ? ' AND e.id = ?' : ''}`;
  const scopeBinds = eventId !== null ? [orgId, eventId] : [orgId];
  const curLo = chicagoMidnightIso(period.start);
  const hi = chicagoMidnightIso(addDays(period.end, 1));
  const lo = chicagoMidnightIso(period.previous.start);
  const dayMod = `${chicagoOffsetMinutes(now)} minutes`;

  // ---- Activity by Austin day, current and previous period in one pass.
  const stream = (kind: string, table: string, alias: string, col: string, extra = '') => `
    SELECT '${kind}' AS kind, date(datetime(${alias}.${col}), ?) AS day
      FROM ${table} ${alias} JOIN events e ON e.id = ${alias}.event_id
     WHERE ${scope} ${extra}
       AND datetime(${alias}.${col}) >= datetime(?) AND datetime(${alias}.${col}) < datetime(?)`;
  const streamBinds = [dayMod, ...scopeBinds, lo, hi];
  const { results: daily } = await db
    .prepare(
      `SELECT kind, day, COUNT(*) AS n FROM (
         ${stream('view', 'event_views', 'v', 'created_at')}
         UNION ALL ${stream('rsvp', 'event_rsvps', 'r', 'created_at', "AND r.status = 'going'")}
         UNION ALL ${stream('save', 'saved_events', 's', 'created_at')}
         UNION ALL ${stream('checkin', 'event_attendance', 'a', 'checked_in_at')}
       ) GROUP BY kind, day`,
    )
    .bind(...streamBinds, ...streamBinds, ...streamBinds, ...streamBinds)
    .all<{ kind: string; day: string; n: number }>();

  const series = period.buckets.map((b) => ({ ...b, ...zero() }));
  const totals = zero();
  const previousTotals = zero();
  for (const row of daily ?? []) {
    const key = KIND_TO_TOTAL[row.kind];
    const n = Number(row.n);
    if (!key) continue;
    if (row.day >= period.start && row.day <= period.end) {
      totals[key] += n;
      const bucket = series.find((b) => row.day >= b.start && row.day <= b.end);
      if (bucket) bucket[key] += n;
    } else if (row.day >= period.previous.start && row.day <= period.previous.end) {
      previousTotals[key] += n;
    }
  }
  const change = {
    views: percentChange(totals.views, previousTotals.views),
    rsvps: percentChange(totals.rsvps, previousTotals.rsvps),
    saves: percentChange(totals.saves, previousTotals.saves),
    checkins: percentChange(totals.checkins, previousTotals.checkins),
  };

  // ---- Funnel over the events that happened (started) in this period, or
  // the one event when scoped. Lifetime counters per event, because "of the
  // people who saw it, how many came" is a property of the event, not of
  // which week the view landed in.
  const funnelWindow =
    eventId !== null
      ? ''
      : `AND datetime(e.start_datetime) >= datetime(?) AND datetime(e.start_datetime) < datetime(?)`;
  const funnelRow = await db
    .prepare(
      `SELECT COUNT(*) AS events,
              COALESCE(SUM(e.view_count), 0) AS view_count,
              COALESCE(SUM(e.rsvp_count), 0) AS rsvp_count,
              COALESCE(SUM(e.save_count), 0) AS save_count,
              COALESCE(SUM((SELECT COUNT(*) FROM event_attendance a WHERE a.event_id = e.id)), 0)
                AS checkin_count
         FROM events e
        WHERE ${scope} AND ${NOT_DRAFT_CONDITION} AND e.status <> 'cancelled' ${funnelWindow}`,
    )
    .bind(...scopeBinds, ...(eventId !== null ? [] : [curLo, hi]))
    .first<Record<string, unknown>>();
  const funnel = { events: Number(funnelRow?.events ?? 0), ...eventFunnel(funnelRow ?? {}) };

  // ---- Audience: distinct people who RSVP'd (going or maybe) or checked in,
  // in this period (org-wide) or ever (one event). Those are the people the
  // org actually reached; viewers are too broad to call an audience.
  const window = (alias: string, col: string) =>
    eventId !== null
      ? ''
      : `AND datetime(${alias}.${col}) >= datetime(?) AND datetime(${alias}.${col}) < datetime(?)`;
  const audienceSql = `
    SELECT r.user_id FROM event_rsvps r JOIN events e ON e.id = r.event_id
     WHERE ${scope} ${window('r', 'created_at')}
    UNION
    SELECT a.user_id FROM event_attendance a JOIN events e ON e.id = a.event_id
     WHERE ${scope} ${window('a', 'checked_in_at')}`;
  const audienceBinds = [
    ...scopeBinds,
    ...(eventId !== null ? [] : [curLo, hi]),
    ...scopeBinds,
    ...(eventId !== null ? [] : [curLo, hi]),
  ];
  const { results: people } = await db
    .prepare(`SELECT u.id, u.year_classification FROM users u WHERE u.id IN (${audienceSql})`)
    .bind(...audienceBinds)
    .all<{ id: number; year_classification: string | null }>();
  const { results: majors } = await db
    .prepare(`SELECT user_id, major FROM user_majors WHERE user_id IN (${audienceSql})`)
    .bind(...audienceBinds)
    .all<{ user_id: number; major: string }>();

  const audienceTotal = (people ?? []).length;
  const yearCounts = new Map<ClassYear, number>();
  for (const p of people ?? []) {
    const y = normalizeClassYear(p.year_classification);
    yearCounts.set(y, (yearCounts.get(y) ?? 0) + 1);
  }
  const classYears = [...CLASS_YEARS, 'Unknown' as const].map((year) => ({
    year,
    count: yearCounts.get(year) ?? 0,
    share: rate(yearCounts.get(year) ?? 0, audienceTotal),
  }));

  // A double major in two colleges counts once in each: "how many of your
  // people are McCombs students" is the question, and they are.
  const collegesByUser = new Map<number, Set<string>>();
  for (const m of majors ?? []) {
    const set = collegesByUser.get(Number(m.user_id)) ?? new Set<string>();
    set.add(collegeForMajor(m.major));
    collegesByUser.set(Number(m.user_id), set);
  }
  const collegeCounts = new Map<string, number>();
  for (const set of collegesByUser.values()) {
    for (const id of set) collegeCounts.set(id, (collegeCounts.get(id) ?? 0) + 1);
  }
  const colleges = [...collegeCounts.entries()]
    // 'Other' is honest but never a "top college".
    .filter(([id]) => id !== OTHER_COLLEGE_ID)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([id, count]) => {
      const college = MAJOR_COLLEGES.find((c) => c.id === id)!;
      return { ...college, count, share: rate(count, audienceTotal) };
    });

  // ---- Where they found you: first-view source, views in this period.
  const { results: sourceRows } = await db
    .prepare(
      `SELECT v.source, COUNT(*) AS n
         FROM event_views v JOIN events e ON e.id = v.event_id
        WHERE ${scope}
          AND datetime(v.created_at) >= datetime(?) AND datetime(v.created_at) < datetime(?)
        GROUP BY v.source`,
    )
    .bind(...scopeBinds, curLo, hi)
    .all<{ source: string | null; n: number }>();
  const sourceCounts = new Map<ViewSource, number>();
  let sourceTotal = 0;
  for (const r of sourceRows ?? []) {
    const s: ViewSource = isViewSource(r.source) ? r.source : 'other';
    sourceCounts.set(s, (sourceCounts.get(s) ?? 0) + Number(r.n));
    sourceTotal += Number(r.n);
  }
  const sources = VIEW_SOURCES.map((source) => ({
    source,
    label: VIEW_SOURCE_LABELS[source],
    count: sourceCounts.get(source) ?? 0,
    share: rate(sourceCounts.get(source) ?? 0, sourceTotal),
  }));

  // ---- Insight cards. Always org-wide and over the last year of events that
  // have started, whatever the range: a week holds one or two events, which
  // is no basis for "Thursdays work best". When scoped to one event, only
  // that event's low-conversion card (if any) is returned.
  const { results: history } = await db
    .prepare(
      `SELECT e.id, e.title, e.start_datetime, e.view_count, e.rsvp_count
         FROM events e
        WHERE e.host_organization_id = ? AND ${NOT_DRAFT_CONDITION} AND e.status <> 'cancelled'
          AND e.is_archived = 0
          AND e.start_datetime <> '' AND e.start_datetime <= ${SQL_NOW_ISO}
          AND datetime(e.start_datetime) >= datetime('now', '-365 days')
        ORDER BY e.start_datetime DESC
        LIMIT 500`,
    )
    .bind(orgId)
    .all<InsightEvent>();
  const pastEvents = (history ?? []).map((e) => ({
    ...e,
    id: Number(e.id),
    view_count: Number(e.view_count ?? 0),
    rsvp_count: Number(e.rsvp_count ?? 0),
  }));
  const lowConversion = lowConversionInsights(pastEvents, eventId !== null ? 500 : 3);
  const insights =
    eventId !== null
      ? lowConversion.filter((card) => card.event_id === eventId)
      : [bestTimeInsight(pastEvents), ...lowConversion].filter((x) => x !== null);

  return {
    range,
    period: {
      start: period.start,
      end: period.end,
      label: period.label,
      previous: period.previous,
      bucket: range === 'week' ? 'day' : 'week',
    },
    series,
    totals,
    previous_totals: previousTotals,
    change,
    funnel,
    audience: { total: audienceTotal, class_years: classYears, colleges },
    sources,
    insights,
  };
}
