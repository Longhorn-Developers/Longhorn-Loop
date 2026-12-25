/**
 * Where org tagging is hooked into the org directory scraper (LOOP-348): the
 * end of the daily run(), and the manual tagOnly option. Fake HornsLink, real
 * SQLite database built from schema.sql.
 *
 * The tagger itself is covered by test_org_tags_sql.ts, and the directory
 * paging by routes/test_org_activity.ts. There is no AI binding here, so orgs
 * get keyword tags and stay queued; tags_checked_at shows who was attempted.
 *
 * Skips below Node 22 (node:sqlite); see routes/harness.ts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchWithRetry } from '../../src/events/polite-fetch';
import { manual, run } from '../../src/scrapers/hornslinkOrgs';
import { createHarness, DatabaseSync, type Harness } from '../routes/harness';

// No network, and no real pauses between pages.
vi.mock('../../src/events/polite-fetch', () => ({
  fetchWithRetry: vi.fn(),
  sleep: vi.fn(async () => {}),
}));

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('hornslinkOrgs: tagging (LOOP-348)', () => {
  let h: Harness;

  const addOrgs = (count: number) => {
    for (let id = 1; id <= count; id++) {
      h.db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(id, `Org ${id}`);
    }
  };
  const attempted = () =>
    h.db.prepare('SELECT COUNT(*) AS n FROM organizations WHERE tags_checked_at IS NOT NULL').get()
      .n;

  beforeEach(() => {
    h = createHarness();
    vi.mocked(fetchWithRetry).mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('tags up to 100 orgs after the daily scrape, including ones it just added', async () => {
    const all = Array.from({ length: 250 }, (_, i) => ({
      Id: String(i + 1),
      Name: `Org ${i + 1}`,
      Summary: `About org ${i + 1}.`,
    }));
    vi.mocked(fetchWithRetry).mockImplementation(async (url: string) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith('/event/search')) {
        return Response.json({ '@odata.count': 0, value: [] });
      }
      const skip = Number(searchParams.get('skip'));
      return Response.json({ '@odata.count': 250, value: all.slice(skip, skip + 100) });
    });

    await run(h.env);
    expect(attempted()).toBe(100);
  });

  it('still tags queued orgs when HornsLink is down', async () => {
    addOrgs(1);
    vi.mocked(fetchWithRetry).mockRejectedValue(new Error('HTTP 503'));

    // The failure still reaches worker.ts, which logs it.
    await expect(run(h.env)).rejects.toThrow('HTTP 503');
    expect(attempted()).toBe(1);
  });

  it('manual tagOnly tags without scraping, 50 by default and 100 at most', async () => {
    addOrgs(250);

    expect(await manual(h.env, { tagOnly: true })).toMatchObject({ fallback: 50, remaining: 250 });
    expect(await manual(h.env, { tagOnly: true, limit: 5 })).toMatchObject({ fallback: 5 });
    expect(await manual(h.env, { tagOnly: true, limit: 9999 })).toMatchObject({ fallback: 100 });
    expect(fetchWithRetry).not.toHaveBeenCalled();
  });
});
