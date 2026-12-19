import { readFileSync } from 'fs';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  monthUrl,
  monthsToFetch,
  parseJsgDateTime,
  parseJsgEvent,
  parseMonthPage,
  scrapeGeosciences,
  type JsgEvent,
} from '../../src/scrapers/geosciences';
import type { Env } from '../../src/worker';

// Real pages from www.jsg.utexas.edu/events (18 Dec 2026), trimmed to the grid,
// the colour legend and the modals. Staff emails are redacted.
function loadPage(name: string): string {
  return readFileSync(
    join(__dirname, '..', '..', 'src', 'scrapers', '__fixtures__', 'geosciences', `${name}.html`),
    'utf-8',
  );
}

const NOV = loadPage('month-2026-11');
const DEC = loadPage('month-2026-12');
const JAN = loadPage('month-2027-01');

const DEC_URL = monthUrl(2026, 11);
const dec = parseMonthPage(DEC, DEC_URL);
const nov = parseMonthPage(NOV, monthUrl(2026, 10));
const jan = parseMonthPage(JAN, monthUrl(2027, 0));
const byId = (events: JsgEvent[], id: string) => events.find((e) => e.id === id)!;

// Before every fixture event.
const EARLY = new Date('2026-10-01T00:00:00Z').getTime();

describe('parseMonthPage', () => {
  it('finds each event once and drops the placeholder block nested inside another', () => {
    // modal-2494 sits INSIDE modal-2500 on the live page. It has no Start line:
    // "More details about this talk will be available soon." It is not an event.
    expect(DEC).toContain('id="modal-2494"');
    expect(dec.map((e) => e.id)).toEqual(['2500', '2493', '2503', '2504']);
    expect(nov.map((e) => e.id)).toEqual(['2489', '2480', '2491', '2499', '2502', '2485', '2492']);
    expect(jan.map((e) => e.id)).toEqual(['2506', '2505']);
  });

  it('reads the title, times and place from the modal', () => {
    const ev = byId(dec, '2500');
    expect(ev.title).toBe('UTIG Fall Seminar Series 2026: AGU Student Extravaganza!');
    expect(ev.start).toBe('December 4, 2026 at 10:30 am');
    expect(ev.end).toBe('December 4, 2026 at 11:30 am');
    expect(ev.location).toBe(
      'UTIG Seminar Conference Room - 10601 Burnet Road, Bldg. 196/ROC 1.603',
    );
    expect(ev.pageUrl).toBe(DEC_URL);
  });

  it('names the unit from the legend by the colour of the event link', () => {
    expect(byId(dec, '2500').unit).toBe('UTIG');
    expect(byId(dec, '2493').unit).toBe('BEG');
    expect(byId(nov, '2489').unit).toBe('EPS');
  });

  it('matches a colour the page writes without its "#"', () => {
    // style="color:bf5700 !important" on the December and January pages, while the
    // legend says #bf5700.
    expect(DEC).toContain('color:bf5700');
    expect(byId(dec, '2503').unit).toBe('JSG');
    expect(byId(jan, '2506').unit).toBe('JSG');
  });

  it('reads the "View Event" link, and only when there is one', () => {
    expect(byId(dec, '2493').viewUrl).toContain('utexas.zoom.us/j/93201377630');
    expect(byId(nov, '2502').viewUrl).toBe('https://foodgloriousfood.eventbrite.com');
    expect(byId(dec, '2500').viewUrl).toBeNull();
  });

  it('reads the description paragraphs as plain text', () => {
    const description = byId(dec, '2493').description ?? '';
    expect(description.startsWith('BEG Seminar Series presented by')).toBe(true);
    expect(description).not.toMatch(/<[a-z]/i);
    // An event with no paragraphs has no description.
    expect(byId(dec, '2500').description).toBeNull();
  });

  it('has no location when the modal has no Location line', () => {
    expect(byId(jan, '2506').location).toBeNull();
    expect(byId(jan, '2505').location).toBeNull();
  });

  it('never carries the "Contact" person or their email into an event', () => {
    for (const ev of [...nov, ...dec, ...jan]) {
      const text = JSON.stringify(ev);
      expect(text).not.toContain('redacted@example.edu');
      expect(text).not.toContain('Contact');
      expect(text).not.toContain('Ruthie');
      expect(text).not.toContain('Halberstadt');
    }
  });

  it('decodes entities in titles', () => {
    expect(byId(dec, '2503').title).toBe('AI for Geoscience – Overview');
  });

  it('reads the same events when the markup is spelled differently', () => {
    // The live page and a reformatted copy differ in exactly these ways: <br />
    // for <br>, spaces after colons in style values, attributes on their own
    // lines, extra whitespace. A parser matched byte for byte against the live
    // markup passes the tests above and breaks on the next template tweak.
    const reformatted = DEC.replace(/<br>/g, '<br />')
      .replace(/(style="[^"]*?)(color|background-color):(?=\S)/g, '$1$2: ')
      .replace(/"\s+(?=[a-z-]+=)/g, '"\n      ')
      .replace(/<strong>/g, '<strong>\n   ')
      .replace(/<\/strong>/g, '\n   </strong>');
    expect(reformatted).not.toBe(DEC);
    expect(parseMonthPage(reformatted, DEC_URL)).toEqual(dec);
  });
});

describe('parseJsgDateTime', () => {
  it('turns the modal text into a zoneless local time', () => {
    expect(parseJsgDateTime('December 4, 2026 at 10:30 am')).toBe('2026-12-04T10:30:00');
    expect(parseJsgDateTime('January 28, 2027 at 1:05 pm')).toBe('2027-01-28T13:05:00');
  });

  it('handles midnight and noon', () => {
    expect(parseJsgDateTime('March 1, 2027 at 12:00 am')).toBe('2027-03-01T00:00:00');
    expect(parseJsgDateTime('March 1, 2027 at 12:30 pm')).toBe('2027-03-01T12:30:00');
  });

  it('turns a date with no time into a bare date (all day)', () => {
    expect(parseJsgDateTime('December 4, 2026')).toBe('2026-12-04');
  });

  it('rejects text that is not a date', () => {
    expect(parseJsgDateTime('next Tuesday')).toBeNull();
    expect(parseJsgDateTime('')).toBeNull();
    expect(parseJsgDateTime('Smarch 4, 2026 at 1:00 pm')).toBeNull();
    expect(parseJsgDateTime('December 4, 2026 at 13:00 pm')).toBeNull();
  });
});

describe('parseJsgEvent', () => {
  it('maps an in-person event', () => {
    const parsed = parseJsgEvent(byId(dec, '2500'), EARLY);
    expect(parsed).not.toBeNull();
    expect(parsed?.source).toBe('jsg');
    expect(parsed?.sourceEventId).toBe('2500');
    expect(parsed?.title).toBe('UTIG Fall Seminar Series 2026: AGU Student Extravaganza!');
    // 10:30 am in Austin on 4 December is CST, UTC-6.
    expect(parsed?.startDatetime).toBe('2026-12-04T16:30:00.000Z');
    expect(parsed?.endDatetime).toBe('2026-12-04T17:30:00.000Z');
    expect(parsed?.venueType).toBe('in_person');
    expect(parsed?.locationFull).toBe(
      'UTIG Seminar Conference Room - 10601 Burnet Road, Bldg. 196/ROC 1.603',
    );
    expect(parsed?.locationShort).toHaveLength(40);
    expect(parsed?.categories).toEqual([{ id: 'jsg-unit-utig', name: 'UTIG' }]);
    expect(parsed?.rsvpUrl).toBeNull();
    expect(parsed?.imageUrl).toBeNull();
    expect(parsed?.imageAspectRatio).toBe('none');
  });

  it('hosts every event under the school, whatever unit the legend credits', () => {
    for (const ev of [...dec, ...nov, ...jan]) {
      expect(parseJsgEvent(ev, EARLY)?.organization).toEqual({
        sourceOrgId: null,
        name: 'Jackson School of Geosciences',
        profilePicture: null,
      });
    }
  });

  it('uses the "View Event" link as the event URL, else the month page', () => {
    expect(parseJsgEvent(byId(dec, '2493'), EARLY)?.eventUrl).toContain('utexas.zoom.us');
    expect(parseJsgEvent(byId(dec, '2500'), EARLY)?.eventUrl).toBe(DEC_URL);
  });

  it('does not let a non-web "View Event" link through', () => {
    const odd: JsgEvent = { ...byId(dec, '2493'), viewUrl: 'javascript:alert(1)' };
    expect(parseJsgEvent(odd, EARLY)?.eventUrl).toBe(DEC_URL);
  });

  it('marks an event online when its title says so, with no location at all', () => {
    expect(parseJsgEvent(byId(jan, '2505'), EARLY)?.venueType).toBe('online');
  });

  it('marks an event online when the location says so', () => {
    const zoom: JsgEvent = { ...byId(dec, '2500'), location: 'Zoom' };
    expect(parseJsgEvent(zoom, EARLY)?.venueType).toBe('online');
  });

  it('leaves an event with no location and no virtual wording in person', () => {
    const parsed = parseJsgEvent(byId(jan, '2506'), EARLY);
    expect(parsed?.venueType).toBe('in_person');
    expect(parsed?.locationFull).toBeNull();
    expect(parsed?.locationShort).toBeNull();
  });

  it('gives an event with no recognised colour no category', () => {
    expect(parseJsgEvent({ ...byId(dec, '2500'), unit: null }, EARLY)?.categories).toEqual([]);
  });

  it('treats a date with no time as the whole Chicago day', () => {
    const allDay: JsgEvent = { ...byId(dec, '2500'), start: 'December 10, 2026', end: null };
    const parsed = parseJsgEvent(allDay, EARLY);
    expect(parsed?.startDatetime).toBe('2026-12-10T06:00:00.000Z');
    expect(parsed?.endDatetime).toBe('2026-12-11T05:59:59.000Z');
  });

  it('skips an event that has already ended, and keeps one still running', () => {
    const ev = byId(dec, '2500');
    expect(parseJsgEvent(ev, new Date('2026-12-04T18:00:00Z').getTime())).toBeNull();
    expect(parseJsgEvent(ev, new Date('2026-12-04T17:00:00Z').getTime())).not.toBeNull();
  });

  it('skips an event whose start cannot be read', () => {
    expect(parseJsgEvent({ ...byId(dec, '2500'), start: 'TBD' }, EARLY)).toBeNull();
  });

  it('drops an end it cannot read rather than the event', () => {
    const parsed = parseJsgEvent({ ...byId(dec, '2500'), end: 'later' }, EARLY);
    expect(parsed).not.toBeNull();
    expect(parsed?.endDatetime).toBeNull();
  });
});

describe('monthsToFetch', () => {
  it('starts with the current month and reaches three further', () => {
    expect(monthsToFetch(new Date('2026-12-18T12:00:00Z').getTime())).toEqual([
      'https://www.jsg.utexas.edu/events/?month=dec&yr=2026',
      'https://www.jsg.utexas.edu/events/?month=jan&yr=2027',
      'https://www.jsg.utexas.edu/events/?month=feb&yr=2027',
      'https://www.jsg.utexas.edu/events/?month=mar&yr=2027',
    ]);
  });

  it('rolls the year over', () => {
    const urls = monthsToFetch(new Date('2026-11-15T12:00:00Z').getTime());
    expect(urls[0]).toContain('month=nov&yr=2026');
    expect(urls[1]).toContain('month=dec&yr=2026');
    expect(urls[2]).toContain('month=jan&yr=2027');
  });

  it('decides the month in Austin, not in UTC', () => {
    // 9 pm on 31 December in Chicago is already 1 January in UTC.
    const urls = monthsToFetch(new Date('2027-01-01T03:00:00Z').getTime());
    expect(urls[0]).toContain('month=dec&yr=2026');
  });
});

function htmlResponse(body: string) {
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/html' } });
}

// The fixtures for the months we have, an empty page for the rest.
function stubSite(failing: string[] = []) {
  const pages: Record<string, string> = { 'dec-2026': DEC, 'jan-2027': JAN };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const u = new URL(url);
      const key = `${u.searchParams.get('month')}-${u.searchParams.get('yr')}`;
      if (failing.includes(key)) return new Response('boom', { status: 500 });
      return htmlResponse(
        pages[key] ?? '<html><body><table class="tec-calendar"></table></body></html>',
      );
    }),
  );
}

describe('scrapeGeosciences', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('reads this month and the next three and drops what is already over', async () => {
    // Only Date is faked, so the real (short) delay between pages still runs.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-18T12:00:00Z'));
    stubSite();
    // No D1 binding: a dry run must never reach ingest.
    const result = await scrapeGeosciences({} as Env, { dryRun: true });
    // December's four events all happened before the 18th; January's two are ahead.
    expect(result.eventsProcessed).toBe(6);
    expect(result.eventsSkipped).toBe(4);
    expect(result.eventsUpserted).toBe(0);
    expect(result.errors).toEqual([]);
  });

  it('keeps the other months when one fails', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-18T12:00:00Z'));
    stubSite(['feb-2027']);
    const result = await scrapeGeosciences({} as Env, { dryRun: true });
    expect(result.eventsProcessed).toBe(6);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain('month=feb&yr=2027');
  }, 30000);

  it('treats months with no events as an empty calendar, not a failure', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-06-10T12:00:00Z'));
    stubSite();
    const result = await scrapeGeosciences({} as Env, { dryRun: true });
    expect(result.eventsProcessed).toBe(0);
    expect(result.errors).toEqual([]);
  });

  it('counts an event that appears on two month pages once', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-18T12:00:00Z'));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => htmlResponse(JAN)),
    );
    const result = await scrapeGeosciences({} as Env, { dryRun: true });
    expect(result.eventsProcessed).toBe(2);
  });
});
