import { readFileSync } from 'fs';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchAllEvents,
  parseTribeEvent,
  scrapeSocialWork,
  withImageMeta,
  type TribeEvent,
} from '../../src/scrapers/socialWork';
import type { Env } from '../../src/worker';

// A real response from socialwork.utexas.edu (18 Dec 2026), five upcoming events
// from one category. Event order: 0 in person with a venue, 1-2 titled
// "(virtual)" with NO venue (`venue: []`), 3 no venue and no "virtual" in the
// title, 4 in person with a venue. The embedded Google Maps key in the
// descriptions is redacted.
function loadFixture(): TribeEvent[] {
  return JSON.parse(
    readFileSync(
      join(__dirname, '..', '..', 'src', 'scrapers', '__fixtures__', 'socialWork', 'events.json'),
      'utf-8',
    ),
  );
}

// Before every fixture event (they start in 2027).
const NOW = new Date('2026-12-18T00:00:00Z').getTime();

const events = loadFixture();

describe('parseTribeEvent: real events', () => {
  it('maps a timed, in-person event', () => {
    const parsed = parseTribeEvent(events[0], NOW);
    expect(parsed).not.toBeNull();
    expect(parsed?.source).toBe('social_work');
    expect(parsed?.sourceEventId).toBe('45505');
    expect(parsed?.title).toBe('Create Your 2027 Vision Board');
    expect(parsed?.eventUrl).toBe(
      'https://socialwork.utexas.edu/event/create-your-2027-vision-board/',
    );
    expect(parsed?.venueType).toBe('in_person');
    expect(parsed?.locationShort).toBe('Walter Webb Hall 2nd Floor');
    expect(parsed?.locationFull).toBe('Walter Webb Hall 2nd Floor, 405 W 25TH ST');
    expect(parsed?.categories).toEqual([{ id: 'tribe_events_cat-258', name: 'Career Services' }]);
    expect(parsed?.rsvpUrl).toBeNull();
    expect(parsed?.visibility).toBe('Public');
  });

  it('hosts every event under the school, not the sub-unit the feed names', () => {
    for (const ev of events) {
      const parsed = parseTribeEvent(ev, NOW);
      expect(parsed?.organization).toEqual({
        sourceOrgId: null,
        name: 'Steve Hicks School of Social Work',
        profilePicture: null,
      });
    }
  });

  it('turns the UTC fields into stored-format instants (noon in Austin is 18:00Z in January)', () => {
    const parsed = parseTribeEvent(events[0], NOW);
    expect(parsed?.startDatetime).toBe('2027-01-20T18:00:00.000Z');
    expect(parsed?.endDatetime).toBe('2027-01-20T19:00:00.000Z');
  });

  it('keeps only the editor text of a description, not the plugin wrapper', () => {
    const description = parseTribeEvent(events[0], NOW)?.description ?? '';
    expect(description.startsWith('Ready to turn those')).toBe(true);
    // The empty date line used to leave a stray "@" at the front...
    expect(description.startsWith('@')).toBe(false);
    // ...and the generated blocks used to leave the organizer contact, the map
    // and the calendar links at the end.
    expect(description).not.toContain('View Organizer Website');
    expect(description).not.toContain('Google Calendar');
    expect(description).not.toContain('iCalendar');
    expect(description).not.toContain('512-232-7362');
    expect(description).not.toMatch(/<[a-z]/i);
    // Entities are decoded exactly once.
    expect(description).toContain('“someday”');
    expect(description).not.toContain('&#8220;');
  });

  it('gives an event with no body of its own a null description, not the footer', () => {
    expect(parseTribeEvent(events[1], NOW)?.description).toBeNull();
    expect(parseTribeEvent(events[2], NOW)?.description).toBeNull();
  });

  it('handles a missing venue, which arrives as an empty array rather than null', () => {
    expect(Array.isArray(events[1].venue)).toBe(true);
    const parsed = parseTribeEvent(events[1], NOW);
    expect(parsed).not.toBeNull();
    expect(parsed?.locationShort).toBeNull();
    expect(parsed?.locationFull).toBeNull();
  });

  it('marks events titled "(virtual)" as online although the site flag says otherwise', () => {
    expect(events[1].is_virtual).toBe(false);
    expect(parseTribeEvent(events[1], NOW)?.venueType).toBe('online');
    expect(parseTribeEvent(events[2], NOW)?.venueType).toBe('online');
  });

  it('leaves an event with no venue and no virtual wording in person', () => {
    expect(parseTribeEvent(events[3], NOW)?.venueType).toBe('in_person');
  });

  it('ignores the free-text city, which has a typo on this site', () => {
    const full = parseTribeEvent(events[4], NOW)?.locationFull ?? '';
    expect(full).not.toContain('Ausitn');
  });

  it('reports no image when the feed says `image: false`', () => {
    expect(events[0].image).toBe(false);
    const parsed = parseTribeEvent(events[0], NOW);
    expect(parsed?.imageUrl).toBeNull();
    expect(parsed?.imageAspectRatio).toBe('none');
    expect(parsed?.imageWidth).toBeNull();
  });
});

describe('parseTribeEvent: cases the real data does not cover', () => {
  const base = events[0];
  const make = (changes: Partial<TribeEvent>): TribeEvent => ({ ...base, ...changes });

  it('treats an all-day event as the whole Chicago day', () => {
    const parsed = parseTribeEvent(
      make({
        all_day: true,
        start_date: '2027-03-10 00:00:00',
        end_date: '2027-03-10 23:59:59',
        // The UTC fields for an all-day event land on the wrong Austin day, which
        // is why the scraper does not read them.
        utc_start_date: '2027-03-10 06:00:00',
        utc_end_date: '2027-03-11 05:59:59',
      }),
      NOW,
    );
    // March 10 2027 is before the DST switch (14 March), so Chicago is UTC-6.
    expect(parsed?.startDatetime).toBe('2027-03-10T06:00:00.000Z');
    expect(parsed?.endDatetime).toBe('2027-03-11T05:59:59.000Z');
  });

  it('marks an event online when the site flag is set, even with a venue and a plain title', () => {
    expect(parseTribeEvent(make({ is_virtual: true }), NOW)?.venueType).toBe('online');
  });

  it('marks an event online when the location itself says so', () => {
    const parsed = parseTribeEvent(
      make({ is_virtual: false, venue: { venue: 'Zoom', address: '' } }),
      NOW,
    );
    expect(parsed?.venueType).toBe('online');
  });

  it('decodes entities in the title and category names', () => {
    const parsed = parseTribeEvent(
      make({
        title: 'Q&amp;A with Alumni &#8211; Spring',
        categories: [
          { id: 7, name: 'Career &amp; Jobs', slug: 'career-jobs', taxonomy: 'tribe_events_cat' },
        ],
      }),
      NOW,
    );
    expect(parsed?.title).toBe('Q&A with Alumni – Spring');
    expect(parsed?.categories).toEqual([{ id: 'tribe_events_cat-7', name: 'Career & Jobs' }]);
  });

  it('falls back to the excerpt when the description has no editor text', () => {
    const parsed = parseTribeEvent(
      make({ description: '', excerpt: '<p>A short summary.</p>' }),
      NOW,
    );
    expect(parsed?.description).toBe('A short summary.');
  });

  it('carries a real web address from the website field and drops anything else', () => {
    expect(parseTribeEvent(make({ website: 'https://example.com/rsvp' }), NOW)?.rsvpUrl).toBe(
      'https://example.com/rsvp',
    );
    // A scheme-less host is read as a host, like the rest of the app does.
    expect(parseTribeEvent(make({ website: 'tickets.example.com/x' }), NOW)?.rsvpUrl).toBe(
      'https://tickets.example.com/x',
    );
    // Prose in the field must not become a link (LOOP-278).
    expect(parseTribeEvent(make({ website: 'see the flyer' }), NOW)?.rsvpUrl).toBeNull();
    expect(parseTribeEvent(make({ website: 'mailto:a@b.c' }), NOW)?.rsvpUrl).toBeNull();
  });

  it('reads an image object', () => {
    const parsed = parseTribeEvent(
      make({ image: { url: 'https://socialwork.utexas.edu/x.jpg', width: 1200, height: 600 } }),
      NOW,
    );
    expect(parsed?.imageUrl).toBe('https://socialwork.utexas.edu/x.jpg');
    expect(parsed?.imageWidth).toBe(1200);
    expect(parsed?.imageHeight).toBe(600);
  });

  it('skips an event that has already ended', () => {
    expect(parseTribeEvent(events[0], new Date('2027-02-01T00:00:00Z').getTime())).toBeNull();
  });

  it('keeps an event that is still running', () => {
    const mid = new Date('2027-01-20T18:30:00Z').getTime();
    expect(parseTribeEvent(events[0], mid)).not.toBeNull();
  });

  it('skips an event with no usable start', () => {
    expect(parseTribeEvent(make({ utc_start_date: '' }), NOW)).toBeNull();
    expect(parseTribeEvent(make({ utc_start_date: 'next Tuesday' }), NOW)).toBeNull();
  });
});

describe('withImageMeta', () => {
  const parsed = parseTribeEvent(events[0], NOW)!;
  const withImage = {
    ...parsed,
    imageUrl: 'https://socialwork.utexas.edu/x.jpg',
    imageAspectRatio: 'horizontal' as const,
  };
  const meta = (width: number | null, height: number | null) => async () => ({
    width,
    height,
    mimeType: width ? 'image/jpeg' : null,
  });

  it('classifies from the real dimensions', async () => {
    expect((await withImageMeta(withImage, meta(1200, 600))).imageAspectRatio).toBe('horizontal');
    expect((await withImageMeta(withImage, meta(600, 1200))).imageAspectRatio).toBe('vertical');
    expect((await withImageMeta(withImage, meta(1000, 980))).imageAspectRatio).toBe('square');
  });

  it('uses the tight band for square', async () => {
    // 1000x900 is 11% wider than tall: outside the 5% band, so not square.
    expect((await withImageMeta(withImage, meta(1000, 900))).imageAspectRatio).toBe('horizontal');
  });

  it('records the size and type it measured', async () => {
    const result = await withImageMeta(withImage, meta(600, 1200));
    expect(result.imageWidth).toBe(600);
    expect(result.imageHeight).toBe(1200);
    expect(result.imageMimeType).toBe('image/jpeg');
  });

  it("falls back to the API's own dimensions when the header cannot be read", async () => {
    const result = await withImageMeta(
      { ...withImage, imageWidth: 500, imageHeight: 900 },
      meta(null, null),
    );
    expect(result.imageAspectRatio).toBe('vertical');
  });

  it('keeps the provisional ratio when nothing can be measured', async () => {
    const result = await withImageMeta(withImage, meta(null, null));
    expect(result.imageAspectRatio).toBe('horizontal');
  });

  it('does not touch an event with no image, or even look for one', async () => {
    const reader = vi.fn(meta(1, 1));
    expect(await withImageMeta(parsed, reader)).toBe(parsed);
    expect(reader).not.toHaveBeenCalled();
  });
});

// A one-event page of the real feed, in the plugin's response shape.
function pageOf(evs: TribeEvent[], totalPages: number) {
  return { events: evs, total: evs.length, total_pages: totalPages };
}

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('fetchAllEvents', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('walks every page and stops at total_pages, never asking for one past it', async () => {
    const requested: number[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const page = Number(new URL(url).searchParams.get('page'));
        requested.push(page);
        // The real API answers a page past the end with a 404.
        if (page > 3)
          return new Response('{"code":"rest_event_archive_page_not_found"}', { status: 404 });
        return jsonResponse(pageOf([events[page - 1]], 3));
      }),
    );
    const all = await fetchAllEvents();
    expect(requested).toEqual([1, 2, 3]);
    expect(all.map((e) => e.id)).toEqual([45505, 45507, 45510]);
  });

  it('treats an empty calendar as no events, not as a failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ events: [], total: 0, total_pages: 0 })),
    );
    expect(await fetchAllEvents()).toEqual([]);
  });
});

describe('scrapeSocialWork', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('fetches and parses but writes nothing on a dry run', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(pageOf(events, 1))),
    );
    // No D1 binding at all: a dry run must never reach ingest.
    const result = await scrapeSocialWork({} as Env, { dryRun: true });
    expect(result.eventsProcessed).toBe(5);
    expect(result.eventsUpserted).toBe(0);
    expect(result.errors).toEqual([]);
  });

  it('reports a fetch failure as an error instead of throwing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('nope', { status: 500 })),
    );
    const result = await scrapeSocialWork({} as Env, { dryRun: true });
    expect(result.eventsProcessed).toBe(0);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain('Fatal error fetching events');
  }, 30000);

  it('keeps going when one event is malformed', async () => {
    const broken = { ...events[0], id: 99999, categories: undefined } as unknown as TribeEvent;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(pageOf([broken, events[1]], 1))),
    );
    const result = await scrapeSocialWork({} as Env, { dryRun: true });
    expect(result.eventsProcessed).toBe(2);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain('99999');
  });
});
