/**
 * tagStaleOrgs (LOOP-348) against a real SQLite database built from schema.sql,
 * with a fake Workers AI binding.
 *
 * What is worth pinning is the queue, not the classifier: an org leaves it only
 * when the LLM tagged the text it currently has, keyword guesses never replace
 * LLM tags, and an org that keeps failing can't block the ones behind it.
 *
 * Skips below Node 22 (node:sqlite); see routes/harness.ts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TAXONOMY_BUCKETS } from '../../shared/taxonomy';
import { orgTaggingText, tagStaleOrgs } from '../src/lib/orgTags';
import { createHarness, DatabaseSync, type Harness } from './routes/harness';

const describeOrSkip = DatabaseSync ? describe : describe.skip;

// Real taxonomy ids, so a renamed tag can't quietly break these.
const [bucketA, bucketB] = TAXONOMY_BUCKETS;
const tagId = (bucket: (typeof TAXONOMY_BUCKETS)[number], i = 0) =>
  `${bucket.id}::${bucket.tags[i]}`;

type PromptOrg = { index: number; title: string; description: string };

describe('orgTaggingText', () => {
  it('sends the bio first, then the description', () => {
    expect(orgTaggingText({ bio: 'Join us!', description: 'We row.' })).toBe('Join us!\n\nWe row.');
  });

  it('uses whichever one exists, and null for neither', () => {
    expect(orgTaggingText({ bio: null, description: 'We row.' })).toBe('We row.');
    expect(orgTaggingText({ bio: 'Join us!', description: null })).toBe('Join us!');
    expect(orgTaggingText({ bio: null, description: null })).toBeNull();
  });
});

describeOrSkip('tagStaleOrgs (LOOP-348)', () => {
  let h: Harness;
  /** Every org the LLM was shown, in order. */
  let prompted: PromptOrg[];

  /** `answer` returns tag ids for an org, or null for "LLM said nothing". */
  const useLlm = (answer: (org: PromptOrg) => string[] | null) => {
    const run = vi.fn(async (_model: string, input: any) => {
      const orgs: PromptOrg[] = JSON.parse(input.messages[1].content.split('EVENTS:')[1]);
      prompted.push(...orgs);
      const results = orgs.flatMap((o) => {
        const tag_ids = answer(o);
        return tag_ids ? [{ index: o.index, tag_ids }] : [];
      });
      return { response: { results } };
    });
    (h.env as any).AI = { run };
    return run;
  };

  const addOrg = (id: number, fields: { name?: string; bio?: string; description?: string } = {}) =>
    h.db
      .prepare('INSERT INTO organizations (id, name, bio, description) VALUES (?, ?, ?, ?)')
      .run(id, fields.name ?? `Org ${id}`, fields.bio ?? null, fields.description ?? null);
  const tagsOf = (id: number) =>
    h.db
      .prepare('SELECT bucket_id, tag, source, score FROM org_tags WHERE org_id = ? ORDER BY rowid')
      .all(id)
      .map((r: any) => ({ ...r }));
  const queue = (id: number) =>
    h.db.prepare('SELECT tags_stale, tags_checked_at FROM organizations WHERE id = ?').get(id);

  beforeEach(() => {
    h = createHarness();
    prompted = [];
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('stores LLM tags and takes the org off the queue', async () => {
    addOrg(1, { name: 'Texas Rowing', bio: 'Join us!', description: 'We row.' });
    const run = useLlm(() => [tagId(bucketA), tagId(bucketB)]);

    expect(await tagStaleOrgs(h.env, 10)).toEqual({
      tagged: 1,
      fallback: 0,
      remaining: 0,
      errors: [],
    });
    expect(prompted[0]).toMatchObject({
      title: 'Texas Rowing',
      description: 'Join us!\n\nWe row.',
    });
    expect(tagsOf(1)).toEqual([
      { bucket_id: bucketA.id, tag: bucketA.tags[0], source: 'semantic', score: 0.72 },
      { bucket_id: bucketB.id, tag: bucketB.tags[0], source: 'semantic', score: 0.72 },
    ]);
    expect(queue(1).tags_stale).toBe(0);
    expect(queue(1).tags_checked_at).not.toBeNull();

    // Nothing queued: the next run costs no LLM call.
    await tagStaleOrgs(h.env, 10);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('replaces the old tags when an org is re-tagged', async () => {
    addOrg(1);
    useLlm(() => [tagId(bucketA)]);
    await tagStaleOrgs(h.env, 10);

    h.db.exec('UPDATE organizations SET tags_stale = 1');
    useLlm(() => [tagId(bucketB)]);
    await tagStaleOrgs(h.env, 10);

    expect(tagsOf(1).map((t: any) => t.bucket_id)).toEqual([bucketB.id]);
  });

  it('keeps an org queued if its text changed while the LLM was running', async () => {
    addOrg(1, { bio: 'Old bio.' });
    useLlm(() => {
      h.db.exec("UPDATE organizations SET bio = 'New bio.', tags_stale = 1 WHERE id = 1");
      return [tagId(bucketA)];
    });
    await tagStaleOrgs(h.env, 10);

    // Tags from the old text beat none, but the new text still gets its turn.
    expect(tagsOf(1)).toHaveLength(1);
    expect(queue(1).tags_stale).toBe(1);
  });

  it('without the LLM, stores at most 4 keyword tags and stays queued', async () => {
    // Far more than four keyword matches.
    addOrg(1, { description: 'concert opera theater poetry comedy improv orchestra hackathon' });

    expect(await tagStaleOrgs(h.env, 10)).toMatchObject({ tagged: 0, fallback: 1, remaining: 1 });
    expect(tagsOf(1)).toHaveLength(4);
    expect(tagsOf(1).every((t: any) => t.source === 'keyword' && t.score === null)).toBe(true);
    expect(queue(1).tags_stale).toBe(1);
    expect(queue(1).tags_checked_at).not.toBeNull();

    // And the LLM replaces them once it is back.
    useLlm(() => [tagId(bucketA)]);
    await tagStaleOrgs(h.env, 10);
    expect(tagsOf(1).map((t: any) => t.source)).toEqual(['semantic']);
  });

  it('never replaces LLM tags with keyword ones', async () => {
    addOrg(1, { description: 'opera theater' });
    useLlm(() => [tagId(bucketA)]);
    await tagStaleOrgs(h.env, 10);
    const before = tagsOf(1);

    h.db.exec('UPDATE organizations SET tags_stale = 1');
    (h.env as any).AI = {
      run: async () => {
        throw new Error('Workers AI is down');
      },
    };
    expect(await tagStaleOrgs(h.env, 10)).toMatchObject({ fallback: 1, remaining: 1 });
    expect(tagsOf(1)).toEqual(before);
  });

  it('honours the limit and reports what is left', async () => {
    for (let id = 1; id <= 25; id++) addOrg(id);
    const run = useLlm(() => [tagId(bucketA)]);

    expect(await tagStaleOrgs(h.env, 15)).toMatchObject({ tagged: 15, remaining: 10 });
    expect(run).toHaveBeenCalledTimes(2); // 10 + 5
  });

  it('skips deleted orgs, and tags them once restored', async () => {
    addOrg(1);
    h.db.exec("UPDATE organizations SET deleted_at = '2026-12-24 00:00:00'");
    const run = useLlm(() => [tagId(bucketA)]);

    expect(await tagStaleOrgs(h.env, 10)).toMatchObject({ tagged: 0, remaining: 0 });
    expect(run).not.toHaveBeenCalled();

    h.db.exec('UPDATE organizations SET deleted_at = NULL');
    expect(await tagStaleOrgs(h.env, 10)).toMatchObject({ tagged: 1 });
  });

  it('moves an org that keeps failing behind the ones not tried yet', async () => {
    addOrg(1);
    addOrg(2);
    useLlm((o) => (o.title === 'Org 1' ? null : [tagId(bucketA)]));

    await tagStaleOrgs(h.env, 1);
    await tagStaleOrgs(h.env, 1);
    expect(prompted.map((o) => o.title)).toEqual(['Org 1', 'Org 2']);
    expect(queue(2).tags_stale).toBe(0);
  });

  it('carries on when saving one org fails', async () => {
    addOrg(1);
    addOrg(2);
    h.db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON org_tags WHEN NEW.org_id = 1
               BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    useLlm(() => [tagId(bucketA)]);

    const result = await tagStaleOrgs(h.env, 10);
    expect(result).toMatchObject({ tagged: 1, remaining: 1 });
    expect(result.errors).toEqual([expect.stringContaining('org 1')]);
    expect(tagsOf(2)).toHaveLength(1);
  });
});
