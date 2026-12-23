/**
 * POST /reports: reporting people, orgs and org posts.
 *
 * Skips below Node 22 (node:sqlite), same as its siblings.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../src/worker';
import { DatabaseSync, createHarness, seedUsers, type Harness } from './harness';

const U = {
  reporter: { id: 1, email: 'reporter@utexas.edu' },
  target: { id: 2, email: 'target@utexas.edu' },
  officer: { id: 3, email: 'officer@utexas.edu' },
};
const ORG = 10;
const LIVE_POST = 100;
const SCHEDULED_POST = 101;

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('POST /reports', () => {
  let h: Harness;
  const realFetch = globalThis.fetch;

  const report = (body: Record<string, unknown>, email: string | null = U.reporter.email) =>
    h.json(email, 'POST', '/reports', {
      reasons: ['other'],
      description: 'Not okay',
      ...body,
    });
  const stored = () => h.db.prepare('SELECT * FROM content_reports').all();

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    h.db.exec(`
      UPDATE users SET bio = 'rude bio' WHERE id = ${U.target.id};
      INSERT INTO organizations (id, name) VALUES (${ORG}, 'Fake Org');
      INSERT INTO org_members (org_id, user_id, role) VALUES (${ORG}, ${U.officer.id}, 'admin');
      INSERT INTO org_posts (id, org_id, body, published_at) VALUES
        (${LIVE_POST}, ${ORG}, 'a bad post', '2026-01-01T00:00:00.000Z'),
        (${LIVE_POST + 5}, ${ORG}, 'a fine post', '2026-01-01T00:00:00.000Z');
      INSERT INTO org_posts (id, org_id, body, publish_at) VALUES
        (${SCHEDULED_POST}, ${ORG}, 'not out yet', '2999-01-01T00:00:00.000Z');
    `);
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
  });

  it('stores a report with what the target said at the time', async () => {
    expect((await report({ target_type: 'user', target_id: U.target.id })).status).toBe(201);
    expect((await report({ target_type: 'org', target_id: ORG })).status).toBe(201);
    expect((await report({ target_type: 'post', target_id: LIVE_POST })).status).toBe(201);

    expect(stored().map((r: any) => r.snapshot)).toEqual([
      'Target Test\nrude bio',
      'Fake Org',
      'a bad post',
    ]);
  });

  it('counts one report per person per thing', async () => {
    await report({ target_type: 'org', target_id: ORG });
    const again = await report({ target_type: 'org', target_id: ORG });
    expect(again.body).toEqual({ ok: true, alreadyReported: true });
    expect(stored()).toHaveLength(1);
  });

  it('refuses bad input and things that are not there', async () => {
    const user = { target_type: 'user', target_id: U.target.id };
    expect((await report(user, null)).status).toBe(401);
    expect((await report({ target_type: 'event', target_id: 1 })).body.error).toBe(
      'INVALID_TARGET',
    );
    expect((await report({ ...user, reasons: [] })).body.error).toBe('MISSING_REASONS');
    // A real code, but not one the form offers for a person.
    expect((await report({ ...user, reasons: ['misinformation'] })).body.error).toBe(
      'MISSING_REASONS',
    );
    expect((await report({ ...user, description: '  ' })).body.error).toBe('MISSING_DESCRIPTION');
    expect((await report({ ...user, target_id: U.reporter.id })).body.error).toBe(
      'CANNOT_REPORT_SELF',
    );
    expect((await report({ ...user, target_id: 999 })).status).toBe(404);
    expect((await report({ target_type: 'post', target_id: SCHEDULED_POST })).status).toBe(404);
    expect(stored()).toHaveLength(0);
  });

  it('hides a reported post from the reporter only', async () => {
    const ids = async (email: string | null) =>
      (await h.json(email, 'GET', `/orgs/${ORG}/posts`)).body.posts.map((p: any) => p.id);
    await report({ target_type: 'post', target_id: LIVE_POST });

    expect(await ids(U.reporter.email)).toEqual([LIVE_POST + 5]);
    for (const other of [U.target.email, U.officer.email, null]) {
      expect(await ids(other)).toContain(LIVE_POST);
    }
  });

  it('emails the moderation inbox once, without the reporter, and survives an outage', async () => {
    const sent = vi.fn(async () => Response.json({ id: 'x' }));
    globalThis.fetch = sent as unknown as typeof fetch;
    Object.assign(h.env as Env, {
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 'k',
      MODERATION_EMAIL: 'mods@example.org',
    });

    await report({ target_type: 'org', target_id: ORG, description: '<b>fake</b>' });
    await report({ target_type: 'org', target_id: ORG });
    expect(sent).toHaveBeenCalledTimes(1);
    const mail = JSON.parse((sent.mock.calls as any)[0][1].body);
    expect(mail.to).toEqual(['mods@example.org']);
    expect(mail.text).toContain('Fake Org');
    expect(JSON.stringify(mail)).not.toContain(U.reporter.email);
    expect(mail.html).toContain('&lt;b&gt;fake');

    sent.mockImplementation(async () => Response.json({}, { status: 500 }));
    expect((await report({ target_type: 'user', target_id: U.target.id })).status).toBe(201);
    expect(stored()).toHaveLength(2);
  });
});
