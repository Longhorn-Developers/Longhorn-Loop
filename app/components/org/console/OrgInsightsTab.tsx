// Insights tab of the org console (LOOP-376, parent LOOP-359).
//
// Figma: "Console · Insights" 10463:37176 and "Event Insights" 10463:41992.
// Top to bottom, 24pt apart: the This week / Month / Semester segmented
// control, the INSIGHT tip, the views bar chart, the funnel, who's coming by
// class year (+ the top-colleges line), where they found you, and one
// low-conversion callout per flagged event.
//
// Everything reads ONE request: GET /orgs/:orgId/analytics?range=&event_id=
// (insights v2, LOOP-370). The old weekly line chart and per-event cards this
// tab used to show were the pre-redesign Analytics tab; the v2 response still
// carries `weekly` for older clients, but nothing here reads it.
//
// GEOMETRY (from the frame XML; every card is a 362-wide white card, 16
// radius, 1pt beige edge, 16pt padding -- the XML's 17 includes the border):
//   eyebrow    14pt line -> 12pt SemiBold caps, secondary grey
//   big number 38pt line -> 32pt Bold
//   bar row    16pt tall: 96pt label (13pt), 8pt gap, flex track (an 8pt bar,
//              170 wide on a 402 frame), 8pt gap, 46pt value (12pt)
//   rows 12pt apart, the eyebrow 12pt above the first row, the footnote (13pt
//   over a 16pt line) 12pt below the last
//   chart      110 tall: bars up to 80pt, 28 wide, label 6pt under its bar
//   tip        12pt padding on the light-orange fill
//
// SCOPED TO AN EVENT. The Events tab's Past card opens this tab with
// `eventFilter` set (the brief's default: "the Past row's Insights button
// opens the Insights tab scoped to that event"). The server then scopes the
// series, funnel, audience and sources to that one event; a dismissible chip
// under the range control says so and is the way back to every event. A
// low-conversion callout also scopes the tab to its event on tap, so the
// funnel for "the one that underperformed" is one press away.

import { ConsoleBar, Pill, SegmentedControl } from '@/app/components/org/console/ConsoleUi';
import { api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import { useThemeColors } from '@/app/lib/themeColors';
import ChipCloseIcon from '@/assets/images/chip-close.svg';
import { type InsightRange, VIEW_SOURCE_LABELS, type ViewSource } from '@/shared/orgInsights';
import { useQuery } from '@tanstack/react-query';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';

interface Totals {
  views: number;
  rsvps: number;
  saves: number;
  checkins: number;
}

interface Funnel {
  viewed: number;
  rsvped: number;
  rsvp_rate: number;
  showed_up: number;
  show_rate: number;
  saved: number;
}

/** GET /orgs/:orgId/analytics (v2, LOOP-370) -- the fields this tab reads. */
interface InsightsResponse {
  range: InsightRange;
  period: {
    start: string;
    end: string;
    label: string | null;
    previous: { start: string; end: string };
    bucket: 'day' | 'week';
  };
  series: ({ start: string; end: string } & Totals)[];
  totals: Totals;
  previous_totals: Totals;
  change: Record<keyof Totals, number | null>;
  funnel: Funnel & { events: number };
  audience: {
    total: number;
    class_years: { year: string; count: number; share: number }[];
    colleges: { id: string; name: string; short: string; count: number; share: number }[];
  };
  sources: { source: ViewSource; label: string; count: number; share: number }[];
  insights: {
    id: 'best_time' | 'low_conversion';
    tone: 'positive' | 'warning';
    title: string;
    body: string;
    event_id: number | null;
  }[];
  events: {
    id: number;
    title: string;
    view_count: number;
    rsvp_count: number;
    save_count: number;
    conversion_rate: number;
    funnel: Funnel;
  }[];
}

const RANGE_SEGMENTS: { key: InsightRange; label: string }[] = [
  { key: 'week', label: 'This week' },
  { key: 'month', label: 'Month' },
  { key: 'semester', label: 'Semester' },
];

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * A YYYY-MM-DD from the server (an Austin calendar date) as a local Date at
 * noon. Noon, not midnight, so a device a few zones west of Austin cannot roll
 * the label back a day -- the date is already the Austin date; only its
 * weekday and month number are wanted.
 */
function ymdDate(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1, 12);
}

function bucketLabel(start: string, bucket: 'day' | 'week'): string {
  const d = ymdDate(start);
  return bucket === 'day' ? WEEKDAY_SHORT[d.getDay()] : `${d.getMonth() + 1}/${d.getDate()}`;
}

/** "VIEWS THIS WEEK", "VIEWS · LAST 4 WEEKS", "VIEWS · FALL 2026". */
function viewsEyebrow(range: InsightRange, label: string | null): string {
  if (range === 'week') return 'Views this week';
  if (range === 'month') return 'Views · last 4 weeks';
  return `Views · ${label ?? 'this semester'}`;
}

/** What the change pill compares against: the previous period of the same shape. */
function previousName(range: InsightRange): string {
  return range === 'week' ? 'last week' : range === 'month' ? 'prior 4 weeks' : 'last term';
}

const pct = (share: number) => `${Math.round(share)}%`;

export default function OrgInsightsTab({
  orgId,
  token,
  eventFilter,
  onEventFilterChange,
}: {
  orgId: number;
  token: string | null;
  eventFilter: 'all' | number;
  onEventFilterChange: (filter: 'all' | number) => void;
}) {
  const colors = useThemeColors();
  const [range, setRange] = useState<InsightRange>('week');

  const insights = useQuery({
    queryKey: orgKeys.analytics(orgId, `${eventFilter}:${range}`),
    queryFn: () =>
      api.get<InsightsResponse>(`/orgs/${orgId}/analytics?event_id=${eventFilter}&range=${range}`, {
        token,
      }),
    enabled: !!token && Number.isFinite(orgId),
  });
  // A Worker deployed before insights v2 (LOOP-370) still answers this route,
  // but with only `weekly` / `events`. The app talks to the deployed Worker by
  // default, so a client ahead of the server must not crash reading
  // `insights` / `audience` off that older shape: treat it as "not available
  // yet" until the server is redeployed.
  const data = isInsightsV2(insights.data) ? insights.data : undefined;
  const serverTooOld = !!insights.data && !data;
  const scopedEvent =
    eventFilter === 'all' ? null : (data?.events.find((e) => e.id === eventFilter) ?? null);

  return (
    <View className="gap-[24px]">
      <View className="gap-[12px]">
        <SegmentedControl segments={RANGE_SEGMENTS} value={range} onChange={setRange} />
        {eventFilter !== 'all' ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Showing ${scopedEvent?.title ?? 'one event'}. Show all events`}
            hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
            onPress={() => onEventFilterChange('all')}
            // Compact chip (36 + slop to 44, app/lib/sizing.ts), up from 28 / 13.
            className="min-h-control-sm flex-row items-center gap-[6px] self-start rounded-full bg-lhlBrandTint px-[14px]"
          >
            <Text
              numberOfLines={1}
              className="font-roboto-medium shrink text-control text-lhlAccent"
            >
              {scopedEvent?.title ?? 'One event'}
            </Text>
            <ChipCloseIcon width={8} height={8} color={colors.accent} />
          </Pressable>
        ) : null}
      </View>

      {insights.isLoading ? (
        <ActivityIndicator color={colors.brand} />
      ) : serverTooOld ? (
        <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
          Insights aren&apos;t available yet. They&apos;ll appear after the next server update.
        </Text>
      ) : insights.isError || !data ? (
        <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
          Could not load insights. Try again in a moment.
        </Text>
      ) : (
        <InsightsBody
          data={data}
          scopedTitle={scopedEvent?.title ?? null}
          onScope={onEventFilterChange}
        />
      )}
    </View>
  );
}

/** True when the response carries every v2 field InsightsBody reads. */
function isInsightsV2(data: InsightsResponse | undefined): data is InsightsResponse {
  return (
    !!data &&
    Array.isArray(data.insights) &&
    Array.isArray(data.events) &&
    Array.isArray(data.series) &&
    Array.isArray(data.sources) &&
    !!data.audience &&
    !!data.funnel &&
    !!data.period &&
    !!data.totals &&
    !!data.change
  );
}

function InsightsBody({
  data,
  scopedTitle,
  onScope,
}: {
  data: InsightsResponse;
  scopedTitle: string | null;
  onScope: (eventId: number) => void;
}) {
  const elevation = useElevation();
  // The tip is the best-time card (only ever computed across every event);
  // low-conversion cards are the callouts at the foot of the tab.
  const tip = data.insights.find((card) => card.id === 'best_time');
  const lowConversion = data.insights.filter((card) => card.id === 'low_conversion');
  const years = data.audience.class_years.filter((row) => row.count > 0);
  const colleges = data.audience.colleges.filter((row) => row.count > 0).slice(0, 3);
  // All six sources always come back; "Other" (older clients, rows from before
  // migration 0035) is shown only when it is actually holding views.
  const sources = data.sources.filter((row) => row.source !== 'other' || row.count > 0);
  const funnel = data.funnel;
  const funnelName =
    scopedTitle ??
    (data.range === 'week'
      ? 'This week'
      : data.range === 'month'
        ? 'Last 4 weeks'
        : (data.period.label ?? 'This semester'));

  return (
    <>
      {tip ? (
        <View className="gap-[2px] rounded-[12px] bg-lhlBrandTint p-[12px]">
          <Text className="font-roboto-semibold text-[12px] uppercase text-lhlAccent">Insight</Text>
          <Text className="font-roboto text-[13px] leading-[16px] text-lhlAccent">{tip.body}</Text>
        </View>
      ) : null}

      <ViewsCard data={data} />

      {/* Ratios are of Viewed, so the three bars read as one narrowing
          funnel. Walk-ins count as showed up, so Showed up can outgrow RSVP'd
          (show_rate over 100%); ConsoleBar clamps the bar, the label stays. */}
      <InsightCard eyebrow={`Funnel · ${funnelName}`}>
        <BarRow
          label="Viewed"
          ratio={funnel.viewed > 0 ? 1 : 0}
          value={funnel.viewed.toLocaleString()}
        />
        <BarRow
          label={`RSVP’d · ${funnel.rsvp_rate}%`}
          ratio={funnel.viewed > 0 ? funnel.rsvped / funnel.viewed : 0}
          value={funnel.rsvped.toLocaleString()}
        />
        <BarRow
          label={`Showed up · ${Math.round(funnel.show_rate)}%`}
          ratio={funnel.viewed > 0 ? funnel.showed_up / funnel.viewed : 0}
          value={funnel.showed_up.toLocaleString()}
        />
        {funnel.saved > 0 ? (
          <Footnote>
            {funnel.saved.toLocaleString()} saved for later. Remind them the day before to convert.
          </Footnote>
        ) : null}
      </InsightCard>

      <InsightCard eyebrow="Who’s coming · by year">
        {years.length === 0 ? (
          <Footnote>Nobody has RSVP’d or checked in during this period yet.</Footnote>
        ) : (
          years.map((row) => (
            <BarRow
              key={row.year}
              label={row.year === 'Unknown' ? 'Not set' : row.year}
              ratio={row.share / 100}
              value={pct(row.share)}
            />
          ))
        )}
        {colleges.length > 0 ? (
          <Footnote>
            Top college:{' '}
            {colleges.map((college) => `${college.short} ${pct(college.share)}`).join(' · ')}
          </Footnote>
        ) : null}
      </InsightCard>

      <InsightCard eyebrow="Where they found you">
        {sources.map((row) => (
          <BarRow
            key={row.source}
            label={VIEW_SOURCE_LABELS[row.source] ?? row.label}
            ratio={row.share / 100}
            value={pct(row.share)}
          />
        ))}
      </InsightCard>

      {/* Low-conversion callout (10463:42134): event title over its RSVP rate
          pill, then the numbers and the server's advice on an 8pt-padded
          grey panel ("Frame 970"). */}
      {lowConversion.map((card) => {
        const event = data.events.find((e) => e.id === card.event_id);
        const stats = event
          ? `${event.view_count.toLocaleString()} views · ${event.rsvp_count.toLocaleString()} going · ${event.save_count.toLocaleString()} saved. `
          : '';
        return (
          <Pressable
            key={`${card.id}-${card.event_id}`}
            accessibilityRole="button"
            accessibilityLabel={`${event?.title ?? card.title}. ${stats}${card.body}`}
            disabled={card.event_id === null}
            onPress={() => card.event_id !== null && onScope(card.event_id)}
            className="gap-[12px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface p-[16px]"
            style={elevation.card}
          >
            <View className="h-[22px] flex-row items-center justify-between gap-[8px]">
              <Text
                numberOfLines={1}
                className="font-roboto-semibold shrink text-[16px] text-lhlInk"
              >
                {event?.title ?? card.title}
              </Text>
              {event ? <Pill label={`${event.conversion_rate}% RSVP rate`} tone="danger" /> : null}
            </View>
            <View className="rounded-[8px] bg-lhlSurfaceGrey p-[8px]">
              <Text className="font-roboto text-[13px] leading-[16px] text-lhlSecondaryTextGrey">
                {stats}
                {card.body}
              </Text>
            </View>
          </Pressable>
        );
      })}
    </>
  );
}

function InsightCard({ eyebrow, children }: { eyebrow: string; children: React.ReactNode }) {
  const elevation = useElevation();
  return (
    <View
      className="gap-[12px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface p-[16px]"
      style={elevation.card}
    >
      <Text
        numberOfLines={1}
        className="font-roboto-semibold text-[12px] uppercase text-lhlSecondaryTextGrey"
      >
        {eyebrow}
      </Text>
      {children}
    </View>
  );
}

function Footnote({ children }: { children: React.ReactNode }) {
  return (
    <Text className="font-roboto text-[13px] leading-[16px] text-lhlSecondaryTextGrey">
      {children}
    </Text>
  );
}

/** One 16pt bar row: 96pt label, flex track, 46pt value (Figma "Bar row" 10463:42068). */
function BarRow({ label, ratio, value }: { label: string; ratio: number; value: string }) {
  return (
    <View className="h-[16px] flex-row items-center gap-[8px]">
      <Text numberOfLines={1} className="font-roboto w-[96px] text-[13px] text-lhlInk">
        {label}
      </Text>
      <ConsoleBar ratio={ratio} />
      <Text
        numberOfLines={1}
        className="font-roboto w-[46px] text-[12px] text-lhlSecondaryTextGrey"
      >
        {value}
      </Text>
    </View>
  );
}

/** Tallest bar (the frame's Thu column: 80 of the 110pt chart). */
const BAR_MAX = 80;
const BAR_WIDTH = 28;
const CHART_LABEL_GAP = 6;
const CHART_LABEL_WIDTH = 36;

/**
 * VIEWS card (10463:42037): eyebrow and total, the change pill top-right, then
 * the bar chart. The busiest bucket is full burnt orange and the rest are the
 * same colour at 40% -- the frame's peach is that tint of the brand over
 * white, and deriving it keeps dark mode right without another token.
 *
 * Week is seven daily bars; Month is four weekly bars; Semester is one per
 * week of the term, which can be 17 -- so bars narrow below 28pt to fit and
 * only every Nth label is drawn.
 */
function ViewsCard({ data }: { data: InsightsResponse }) {
  const elevation = useElevation();
  const colors = useThemeColors();
  const [width, setWidth] = useState(0);
  const series = data.series;
  const max = Math.max(0, ...series.map((b) => b.views));
  const peakIndex = max > 0 ? series.findIndex((b) => b.views === max) : -1;
  const change = data.change.views;

  const n = Math.max(1, series.length);
  const barWidth = width > 0 ? Math.min(BAR_WIDTH, (width / n) * 0.6) : BAR_WIDTH;
  const step = n > 1 ? (width - barWidth) / (n - 1) : 0;
  // About one label per 36pt, so "11/3"-style labels never collide.
  const labelEvery =
    width > 0 ? Math.max(1, Math.ceil(n / Math.max(1, Math.floor(width / CHART_LABEL_WIDTH)))) : 1;

  return (
    <View
      className="gap-[12px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface p-[16px]"
      style={elevation.card}
    >
      <View className="flex-row justify-between gap-[8px]">
        <View className="gap-[2px]">
          <Text className="font-roboto-semibold text-[12px] uppercase text-lhlSecondaryTextGrey">
            {viewsEyebrow(data.range, data.period.label)}
          </Text>
          <Text className="font-roboto-bold text-[32px] leading-[38px] text-lhlInk">
            {data.totals.views.toLocaleString()}
          </Text>
        </View>
        {/* Null when the previous period had no views: "up ∞%" says nothing. */}
        {change !== null ? (
          <View className="pt-[16px]">
            <Pill
              label={`${change >= 0 ? '▲' : '▼'} ${Math.abs(Math.round(change))}% vs ${previousName(data.range)}`}
              tone={change >= 0 ? 'tint' : 'neutral'}
            />
          </View>
        ) : null}
      </View>

      <View
        className="h-[110px] justify-end"
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        accessible
        accessibilityLabel={series
          .map((b) => `${bucketLabel(b.start, data.period.bucket)}: ${b.views} views`)
          .join(', ')}
      >
        {width > 0 ? (
          <>
            <Svg width={width} height={BAR_MAX}>
              {series.map((bucket, i) => {
                // A zero bucket keeps a 2pt stub so a quiet day reads as quiet,
                // not as a missing column.
                const h = max > 0 ? Math.max(2, (bucket.views / max) * BAR_MAX) : 2;
                return (
                  <Rect
                    key={bucket.start}
                    x={i * step}
                    y={BAR_MAX - h}
                    width={barWidth}
                    height={h}
                    rx={4}
                    fill={colors.brand}
                    fillOpacity={i === peakIndex ? 1 : 0.4}
                  />
                );
              })}
            </Svg>
            <View style={{ height: 14, marginTop: CHART_LABEL_GAP }}>
              {series.map((bucket, i) =>
                i % labelEvery === 0 ? (
                  <Text
                    key={bucket.start}
                    numberOfLines={1}
                    className="font-roboto absolute text-center text-[11px] leading-[14px] text-lhlSecondaryTextGrey"
                    style={{
                      left: i * step + barWidth / 2 - CHART_LABEL_WIDTH / 2,
                      width: CHART_LABEL_WIDTH,
                    }}
                  >
                    {bucketLabel(bucket.start, data.period.bucket)}
                  </Text>
                ) : null,
              )}
            </View>
          </>
        ) : null}
      </View>
    </View>
  );
}
