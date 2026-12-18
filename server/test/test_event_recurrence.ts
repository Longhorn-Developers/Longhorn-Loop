// shared/eventRecurrence.ts (LOOP-398): the series expansion behind the create
// wizard's "When is it?" step. Each case is a way a series has gone wrong in
// some calendar somewhere -- the DST hour, the 31st, the open-ended rule.

import { describe, expect, it } from 'vitest';
import {
  MAX_SERIES_OCCURRENCES,
  chicagoOffsetHours,
  describeRulePattern,
  describeRuleSentence,
  describeRuleShort,
  describeOccurrences,
  expandSchedule,
  formatWeekdaysShort,
  formatAustinTimeRange,
  formatDateRange,
  isoFromWall,
  msFromWall,
  ruleDates,
  wallFromIso,
  withAustinDate,
  withAustinTime,
  type RepeatRule,
  type ScheduleInput,
} from '../../shared/eventRecurrence';

const weekly = (weekdays: number[], end: RepeatRule['end'], interval = 1): RepeatRule => ({
  frequency: 'weekly',
  interval,
  weekdays,
  end,
});

function schedule(partial: Partial<ScheduleInput>): ScheduleInput {
  return {
    // Tue Jan 12 2027, 6:00-7:00 PM CST.
    startIso: '2027-01-13T00:00:00.000Z',
    endIso: '2027-01-13T01:00:00.000Z',
    allDay: false,
    repeat: null,
    pickedDates: [],
    excludedDates: [],
    addedDates: [],
    ...partial,
  };
}

describe('Chicago offset', () => {
  it('agrees with ICU for every hour of 2026-2028', () => {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago',
      timeZoneName: 'shortOffset',
    });
    for (let ms = Date.UTC(2026, 0, 1); ms < Date.UTC(2029, 0, 1); ms += 3_600_000) {
      const name = fmt.formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value;
      expect(`GMT${chicagoOffsetHours(ms)}`, new Date(ms).toISOString()).toBe(name);
    }
  });

  it('resolves the skipped and repeated hours', () => {
    // 2027-03-14 2:30 AM does not exist: read as CST, i.e. 3:30 CDT.
    expect(
      new Date(msFromWall({ year: 2027, month: 3, day: 14, hour: 2, minute: 30 })).toISOString(),
    ).toBe('2027-03-14T08:30:00.000Z');
    // 2027-11-07 1:30 AM happens twice: the first (CDT) wins.
    expect(
      new Date(msFromWall({ year: 2027, month: 11, day: 7, hour: 1, minute: 30 })).toISOString(),
    ).toBe('2027-11-07T06:30:00.000Z');
  });

  it('round-trips wall time', () => {
    const iso = isoFromWall({ year: 2027, month: 7, day: 4, hour: 21, minute: 15 });
    expect(iso).toBe('2027-07-05T02:15:00.000Z');
    expect(wallFromIso(iso)).toMatchObject({ year: 2027, month: 7, day: 4, hour: 21, minute: 15 });
  });

  it('edits the date or the time in Austin terms, whatever the device zone', () => {
    const base = '2027-01-13T00:00:00.000Z'; // Jan 12, 6 PM CST
    // A picker in America/Chicago returning Mar 20 (any time that day, Austin).
    const picked = new Date('2027-03-20T17:00:00.000Z');
    expect(withAustinDate(base, picked)).toBe('2027-03-20T23:00:00.000Z'); // 6 PM CDT
    expect(withAustinTime(base, new Date('2027-01-01T15:30:00.000Z'))).toBe(
      '2027-01-12T15:30:00.000Z', // 9:30 AM CST on Jan 12
    );
  });
});

describe('ruleDates', () => {
  it('runs weekly on several days, from the anchor on', () => {
    expect(ruleDates('2027-01-12', weekly([2, 4], { kind: 'count', count: 5 }))).toEqual([
      '2027-01-12',
      '2027-01-14',
      '2027-01-19',
      '2027-01-21',
      '2027-01-26',
    ]);
  });

  it('skips chosen days earlier in the anchor week', () => {
    // Anchor on a Thursday; Tuesday of that week is already past.
    expect(ruleDates('2027-01-14', weekly([2, 4], { kind: 'count', count: 3 }))).toEqual([
      '2027-01-14',
      '2027-01-19',
      '2027-01-21',
    ]);
  });

  it('honours an interval of whole weeks', () => {
    expect(ruleDates('2027-01-12', weekly([2], { kind: 'count', count: 3 }, 2))).toEqual([
      '2027-01-12',
      '2027-01-26',
      '2027-02-09',
    ]);
  });

  it('falls back to the anchor weekday when none are chosen', () => {
    expect(ruleDates('2027-01-12', weekly([], { kind: 'count', count: 2 }))).toEqual([
      '2027-01-12',
      '2027-01-19',
    ]);
  });

  it('stops on an inclusive until date', () => {
    expect(ruleDates('2027-01-12', weekly([2, 4], { kind: 'until', date: '2027-01-21' }))).toEqual([
      '2027-01-12',
      '2027-01-14',
      '2027-01-19',
      '2027-01-21',
    ]);
  });

  it('repeats daily', () => {
    expect(
      ruleDates('2027-02-27', {
        frequency: 'daily',
        interval: 1,
        weekdays: [],
        end: { kind: 'count', count: 3 },
      }),
    ).toEqual(['2027-02-27', '2027-02-28', '2027-03-01']);
  });

  it('repeats monthly and skips months without the day', () => {
    expect(
      ruleDates('2027-01-31', {
        frequency: 'monthly',
        interval: 1,
        weekdays: [],
        end: { kind: 'count', count: 4 },
      }),
    ).toEqual(['2027-01-31', '2027-03-31', '2027-05-31', '2027-07-31']);
  });

  // The month guard used to run out before the count did, since a 31st is in
  // only 7 months of 12: count 20 gave 19 dates and "never" gave 37 (LOOP-398).
  it('reaches the full count for a monthly rule on the 31st', () => {
    const monthly31 = (end: RepeatRule['end'], interval = 1): RepeatRule => ({
      frequency: 'monthly',
      interval,
      weekdays: [],
      end,
    });
    const twenty = ruleDates('2027-01-31', monthly31({ kind: 'count', count: 20 }));
    expect(twenty).toHaveLength(20);
    expect(twenty.every((d) => d.endsWith('-31'))).toBe(true);
    expect(ruleDates('2027-01-31', monthly31({ kind: 'never' }))).toHaveLength(
      MAX_SERIES_OCCURRENCES,
    );
    // Every 3 months from Jan 31 lands on Jan, Apr (30 days), Jul, Oct: half
    // the steps are skipped, and the count is still met.
    expect(ruleDates('2027-01-31', monthly31({ kind: 'count', count: 20 }, 3))).toHaveLength(20);
  });

  it('reaches the full count for a yearly Feb 29 rule', () => {
    const leap = ruleDates('2028-02-29', {
      frequency: 'monthly',
      interval: 12,
      weekdays: [],
      end: { kind: 'count', count: 30 },
    });
    expect(leap).toHaveLength(30);
    // 2100 is not a leap year, so the series steps over it.
    expect(leap).not.toContain('2100-02-29');
    expect(leap).toContain('2104-02-29');
  });

  it('caps an open-ended rule', () => {
    const never = ruleDates('2027-01-12', {
      frequency: 'daily',
      interval: 1,
      weekdays: [],
      end: { kind: 'never' },
    });
    expect(never).toHaveLength(MAX_SERIES_OCCURRENCES);
    // A count above the cap is clamped too.
    expect(ruleDates('2027-01-12', weekly([2], { kind: 'count', count: 500 }))).toHaveLength(
      MAX_SERIES_OCCURRENCES,
    );
  });
});

describe('expandSchedule', () => {
  it('is one occurrence for a single event', () => {
    expect(expandSchedule(schedule({}))).toEqual([
      {
        date: '2027-01-12',
        startIso: '2027-01-13T00:00:00.000Z',
        endIso: '2027-01-13T01:00:00.000Z',
      },
    ]);
  });

  it('keeps 6 PM Austin across the March DST change', () => {
    const occ = expandSchedule(
      schedule({ repeat: weekly([2], { kind: 'until', date: '2027-03-16' }) }),
    );
    const mar9 = occ.find((o) => o.date === '2027-03-09')!;
    const mar16 = occ.find((o) => o.date === '2027-03-16')!;
    // CST (UTC-6) before the 14th, CDT (UTC-5) after: the UTC hour moves so
    // the Austin hour does not.
    expect(mar9.startIso).toBe('2027-03-10T00:00:00.000Z');
    expect(mar16.startIso).toBe('2027-03-16T23:00:00.000Z');
    expect(mar16.endIso).toBe('2027-03-17T00:00:00.000Z');
    expect(formatAustinTimeRange(mar16.startIso, mar16.endIso)).toBe('6:00 – 7:00 PM');
  });

  it('keeps the Austin time across the November change too', () => {
    const occ = expandSchedule(
      schedule({
        startIso: '2027-10-26T23:00:00.000Z', // Tue Oct 26, 6 PM CDT
        endIso: '2027-10-27T00:00:00.000Z',
        repeat: weekly([2], { kind: 'count', count: 3 }),
      }),
    );
    // The clocks go back on Sun Nov 7 2027.
    expect(occ.map((o) => o.startIso)).toEqual([
      '2027-10-26T23:00:00.000Z',
      '2027-11-02T23:00:00.000Z', // Tue Nov 2, 6 PM CDT
      '2027-11-10T00:00:00.000Z', // Tue Nov 9, 6 PM CST
    ]);
  });

  it('applies exclusions and added dates, then the cap', () => {
    const occ = expandSchedule(
      schedule({
        repeat: weekly([2, 4], { kind: 'count', count: 4 }),
        excludedDates: ['2027-01-14'],
        addedDates: ['2027-01-30'],
      }),
    );
    expect(occ.map((o) => o.date)).toEqual([
      '2027-01-12',
      '2027-01-19',
      '2027-01-21',
      '2027-01-30',
    ]);

    const many = Array.from({ length: 80 }, (_, i) => {
      const d = new Date(Date.UTC(2027, 1, 1 + i));
      return d.toISOString().slice(0, 10);
    });
    expect(expandSchedule(schedule({ pickedDates: many }))).toHaveLength(MAX_SERIES_OCCURRENCES);
  });

  it('uses picked dates in order, at the start time', () => {
    const occ = expandSchedule(
      schedule({ pickedDates: ['2027-01-28', '2027-01-12', '2027-01-20'] }),
    );
    expect(occ.map((o) => o.date)).toEqual(['2027-01-12', '2027-01-20', '2027-01-28']);
    expect(occ[2].startIso).toBe('2027-01-29T00:00:00.000Z');
  });

  it('runs all-day occurrences midnight to 23:59:59 Austin', () => {
    const [occ] = expandSchedule(schedule({ allDay: true }));
    expect(occ.startIso).toBe('2027-01-12T06:00:00.000Z');
    expect(occ.endIso).toBe('2027-01-13T05:59:59.000Z');
  });

  it('keeps an overnight end on the following day', () => {
    const occ = expandSchedule(
      schedule({
        startIso: '2027-01-13T04:00:00.000Z', // Jan 12, 10 PM
        endIso: '2027-01-13T07:00:00.000Z', // Jan 13, 1 AM
        repeat: weekly([2], { kind: 'count', count: 2 }),
      }),
    );
    expect(occ[1]).toEqual({
      date: '2027-01-19',
      startIso: '2027-01-20T04:00:00.000Z',
      endIso: '2027-01-20T07:00:00.000Z',
    });
  });
});

describe('words', () => {
  const rule = weekly([2, 4], { kind: 'count', count: 12 });
  it('describes a weekly rule the way the frames do', () => {
    expect(describeRuleShort(rule, '2027-01-12')).toBe('Weekly on Tue, Thu');
    expect(describeRuleSentence(rule, '2027-01-12')).toBe('Weekly on Tuesday and Thursday.');
    expect(describeRulePattern(rule, '2027-01-12')).toBe('Tuesdays and Thursdays');
    expect(formatDateRange('2027-01-12', '2027-02-18', true)).toBe('Jan 12 – Feb 18, 2027');
    expect(formatDateRange('2027-01-12', '2027-01-28')).toBe('Jan 12 – Jan 28');
  });
});

describe('describeOccurrences (LOOP-399 Review & post)', () => {
  // Tue Jan 12 2027, 6-7 PM Austin.
  const start = isoFromWall({ year: 2027, month: 1, day: 12, hour: 18, minute: 0, second: 0 });
  const end = isoFromWall({ year: 2027, month: 1, day: 12, hour: 19, minute: 0, second: 0 });
  const base: ScheduleInput = {
    startIso: start,
    endIso: end,
    allDay: false,
    repeat: null,
    pickedDates: [],
    excludedDates: [],
    addedDates: [],
  };

  it('reads a weekly series the way the Figma does', () => {
    const occ = expandSchedule({
      ...base,
      repeat: weekly([2, 4], { kind: 'until', date: '2027-02-18' }),
    });
    expect(occ).toHaveLength(12);
    expect(describeOccurrences(occ, false)).toBe('Tue & Thu · 6:00 – 7:00 PM · Jan 12 – Feb 18');
  });

  it('reads a single event as its day and times', () => {
    expect(describeOccurrences(expandSchedule(base), false)).toBe('Tue, Jan 12 · 6:00 – 7:00 PM');
    expect(describeOccurrences(expandSchedule({ ...base, allDay: true }), true)).toBe(
      'Tue, Jan 12 · All day',
    );
  });

  it('names both days for an event that ends on another one', () => {
    const late = isoFromWall({ year: 2027, month: 1, day: 13, hour: 1, minute: 0, second: 0 });
    expect(describeOccurrences(expandSchedule({ ...base, endIso: late }), false)).toBe(
      'Tue, Jan 12, 6:00 PM – Wed, Jan 13, 1:00 AM',
    );
  });

  it('drops the weekdays once there are too many to be useful', () => {
    expect(formatWeekdaysShort([1, 3, 5])).toBe('Mon, Wed & Fri');
    expect(formatWeekdaysShort([1, 2, 3, 4])).toBeNull();
    const daily = expandSchedule({
      ...base,
      repeat: { frequency: 'daily', interval: 1, weekdays: [], end: { kind: 'count', count: 7 } },
    });
    expect(describeOccurrences(daily, false)).toBe('6:00 – 7:00 PM · Jan 12 – Jan 18');
  });
});
