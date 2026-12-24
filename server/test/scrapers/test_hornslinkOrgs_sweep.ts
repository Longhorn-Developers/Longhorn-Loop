/**
 * The daily org directory sweep (LOOP-348): run() against a fake HornsLink
 * directory and a real SQLite database built from schema.sql.
 *
 * run() used to read one page and stop, so only the first 100 orgs were ever
 * refreshed and nothing failed. These pin that it reaches the last org, that
 * the per-org roster fetches stay on the first page, and that it always stops.
 *
 * Skips below Node 22 (node:sqlite); see routes/harness.ts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchWithRetry } from '../../src/events/polite-fetch';
import { run } from '../../src/scrapers/hornslinkOrgs';
import { createHarness, DatabaseSync, type Harness } from '../routes/harness';

// No network, and no real pauses between pages.
vi.mock('../../src/events/polite-fetch', () => ({
  fetchWithRetry: vi.fn(),
  sleep: vi.fn(async () => {}),
}));

const describeOrSkip = DatabaseSync ? describe : describe.skip;

const org = (id: number) => ({
  Id: String(id),
  Name: `Org ${id}`,
  WebsiteKey: `org${id}`,
  Summary: `About org ${id}.`,
});

describeOrSkip('hornslinkOrgs run(): whole-directory sweep (LOOP-348)', () => {
  let h: Harness;
  let directorySkips: number[];
  let rosterFetches: string[];

  /** Serve `total` orgs, honouring skip/top. `failAt` makes that page throw. */
  const serveDirectory = (total: number, failAt?: number) => {
    const all = Array.from({ length: total }, (_, i) => org(i + 1));
    vi.mocked(fetchWithRetry).mockImplementation(async (url: string) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith('/roster')) {
        rosterFetches.push(pathname);
        return new Response('<html></html>');
      }
      const skip = Number(searchParams.get('skip'));
      directorySkips.push(skip);
      if (skip === failAt) throw new Error('HTTP 500: Server Error');
      return Response.json({
        '@odata.count': total,
        value: all.slice(skip, skip + Number(searchParams.get('top'))),
      });
    });
  };

  const described = () =>
    h.db.prepare('SELECT COUNT(*) AS n FROM organizations WHERE description IS NOT NULL').get().n;

  beforeEach(() => {
    h = createHarness();
    directorySkips = [];
    rosterFetches = [];
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('saves every org, not just the first 100', async () => {
    serveDirectory(250);
    await run(h.env);

    expect(directorySkips).toEqual([0, 100, 200]);
    expect(described()).toBe(250);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('stops at the total without fetching an empty extra page', async () => {
    serveDirectory(200);
    await run(h.env);
    expect(directorySkips).toEqual([0, 100]);
  });

  it('reads roster pages for the first page of orgs only', async () => {
    serveDirectory(250);
    await run(h.env);
    expect(rosterFetches).toHaveLength(100);
    expect(rosterFetches).not.toContain('/engage/organization/org101/roster');
  });

  it('keeps earlier pages and reports it when a page fails', async () => {
    serveDirectory(300, 100);
    await run(h.env);

    expect(directorySkips).toEqual([0, 100]);
    expect(described()).toBe(100);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringMatching(/STOPPED EARLY at skip=100.*HTTP 500/),
    );
  });

  it('gives up if the directory never ends', async () => {
    // No count, and the same page whatever `skip` says.
    vi.mocked(fetchWithRetry).mockImplementation(async (url: string) => {
      if (url.endsWith('/roster')) return new Response('<html></html>');
      directorySkips.push(Number(new URL(url).searchParams.get('skip')));
      return Response.json({ value: [org(1)] });
    });
    await run(h.env);

    expect(directorySkips).toHaveLength(50);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('STOPPED EARLY'));
  });
});
