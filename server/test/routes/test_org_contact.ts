/**
 * Org socials, public contact email and officer titles (LOOP-337), through
 * orgRoutes against a real SQLite database built from server/schema.sql.
 *
 * Pins: admins write, editors and strangers can't; the public profile carries
 * socials, contact_email and titles but never president_email; the social cap
 * and duplicate rules match /users/me/socials.
 *
 * Skips below Node 22 (node:sqlite). CI runs Node 20 and does not run this
 * suite; this is a local guard.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { orgRoutes } from '../../src/routes/orgs.worker';
import type { Env } from '../../src/worker';

let DatabaseSync: (new (path: string) => any) | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const JWT_SECRET = 'test-secret';
const ORG = 900;
const OTHER_ORG = 901;
const USERS = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
  stranger: { id: 3, email: 'stranger@utexas.edu' },
  otherAdmin: { id: 4, email: 'other@utexas.edu' },
};

class SqliteD1Statement {
  private params: unknown[] = [];
  constructor(
    private readonly db: any,
    private readonly sql: string,
  ) {}
  bind(...params: unknown[]): SqliteD1Statement {
    this.params = params;
    return this;
  }
  async first(): Promise<Record<string, unknown> | null> {
    return this.db.prepare(this.sql).get(...this.params) ?? null;
  }
  async all(): Promise<{ results: Record<string, unknown>[] }> {
    return { results: this.db.prepare(this.sql).all(...this.params) };
  }
  async run(): Promise<{ meta: { last_row_id: number; changes: number } }> {
    const r = this.db.prepare(this.sql).run(...this.params);
    return {
      meta: { last_row_id: Number(r.lastInsertRowid ?? 0), changes: Number(r.changes ?? 0) },
    };
  }
}

class SqliteD1 {
  constructor(private readonly db: any) {}
  prepare(sql: string): SqliteD1Statement {
    return new SqliteD1Statement(this.db, sql);
  }
}

async function signJwt(email: string): Promise<string> {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=/g, '');
  const now = Math.floor(Date.now() / 1000);
  const signingInput = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ email, iat: now, exp: now + 60 })}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(JWT_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/=/g, '')}`;
}

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('org socials, contact email, titles (LOOP-337)', () => {
  let db: any;
  let env: Env;

  async function call(
    who: keyof typeof USERS,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    const token = await signJwt(USERS[who].email);
    return orgRoutes.request(
      `http://longhorn-loop.test${path}`,
      {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      env,
    );
  }
  const profile = async () =>
    (await call('stranger', 'GET', `/${ORG}/profile`)).json() as Promise<any>;

  afterEach(() => vi.unstubAllGlobals());

  beforeEach(() => {
    // probeSocialUrl HEADs the link; every link "exists" here.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 200 })),
    );
    db = new DatabaseSync!(':memory:');
    db.exec(readFileSync(join(__dirname, '..', '..', 'schema.sql'), 'utf-8'));
    for (const u of Object.values(USERS)) {
      db.prepare(
        `INSERT INTO users (id, email, first_name, last_name) VALUES (?, ?, 'T', 'U')`,
      ).run(u.id, u.email);
    }
    db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?), (?, ?)').run(
      ORG,
      'Robotics Club',
      OTHER_ORG,
      'Chess Club',
    );
    db.prepare(`INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin')`).run(
      ORG,
      USERS.admin.id,
    );
    db.prepare(`INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'editor')`).run(
      ORG,
      USERS.editor.id,
    );
    db.prepare(`INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin')`).run(
      OTHER_ORG,
      USERS.otherAdmin.id,
    );
    env = { DB: new SqliteD1(db) as unknown as D1Database, JWT_SECRET } as Env;
  });

  it('lets an admin link socials that show on the public profile', async () => {
    const res = await call('admin', 'POST', `/${ORG}/socials`, {
      platform: 'instagram',
      url: 'instagram.com/utrobotics',
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as any).social).toEqual({
      platform: 'instagram',
      url: 'https://instagram.com/utrobotics',
    });
    expect((await profile()).socials).toEqual([
      { platform: 'instagram', url: 'https://instagram.com/utrobotics' },
    ]);
  });

  it('applies the user-socials rules: wrong host, duplicate, cap', async () => {
    const wrongHost = await call('admin', 'POST', `/${ORG}/socials`, {
      platform: 'instagram',
      url: 'https://example.com/x',
    });
    expect(wrongHost.status).toBe(400);

    await call('admin', 'POST', `/${ORG}/socials`, { platform: 'discord', url: 'discord.gg/abc' });
    const dup = await call('admin', 'POST', `/${ORG}/socials`, {
      platform: 'discord',
      url: 'discord.gg/xyz',
    });
    expect(dup.status).toBe(409);
    expect(((await dup.json()) as any).error).toBe('ALREADY_LINKED');

    for (const [platform, url] of [
      ['linkedin', 'linkedin.com/company/x'],
      ['linktree', 'linktr.ee/x'],
      ['slack', 'x.slack.com'],
      ['link', 'https://utrobotics.org'],
    ]) {
      expect((await call('admin', 'POST', `/${ORG}/socials`, { platform, url })).status).toBe(201);
    }
    const over = await call('admin', 'POST', `/${ORG}/socials`, {
      platform: 'instagram',
      url: 'instagram.com/x',
    });
    expect(((await over.json()) as any).error).toBe('MAX_SOCIALS');

    expect((await call('admin', 'DELETE', `/${ORG}/socials/discord`)).status).toBe(200);
    expect((await profile()).socials).toHaveLength(4);
  });

  it('keeps every write admin-only', async () => {
    for (const who of ['editor', 'stranger'] as const) {
      // Editors manage events, not the org's identity; strangers nothing.
      const expected = 403;
      expect(
        (await call(who, 'POST', `/${ORG}/socials`, { platform: 'link', url: 'https://a.org' }))
          .status,
      ).toBe(expected);
      expect(
        (await call(who, 'PUT', `/${ORG}/contact-email`, { contact_email: 'a@b.org' })).status,
      ).toBe(expected);
      expect(
        (await call(who, 'PUT', `/${ORG}/members/${USERS.admin.id}/title`, { title: 'President' }))
          .status,
      ).toBe(expected);
    }
  });

  it('sets a public contact email, and never exposes president_email', async () => {
    db.prepare('UPDATE organizations SET president_email = ? WHERE id = ?').run(
      'private-president@utexas.edu',
      ORG,
    );
    const res = await call('admin', 'PUT', `/${ORG}/contact-email`, {
      contact_email: '  Officers@UTRobotics.org ',
    });
    expect(((await res.json()) as any).org.contact_email).toBe('officers@utrobotics.org');

    const data = await profile();
    expect(data.org.contact_email).toBe('officers@utrobotics.org');
    expect(JSON.stringify(data)).not.toContain('private-president');

    expect(
      (await call('admin', 'PUT', `/${ORG}/contact-email`, { contact_email: 'nope' })).status,
    ).toBe(400);
    expect((await call('admin', 'PUT', `/${ORG}/contact-email`, {})).status).toBe(400);
    await call('admin', 'PUT', `/${ORG}/contact-email`, { contact_email: null });
    expect((await profile()).org.contact_email).toBeNull();
  });

  it('titles officers on the public leadership list and the console', async () => {
    const res = await call('admin', 'PUT', `/${ORG}/members/${USERS.editor.id}/title`, {
      title: '  VP of   Outreach ',
    });
    expect(((await res.json()) as any).title).toBe('VP of Outreach');

    const leaders = (await profile()).leadership;
    expect(leaders.map((l: any) => l.title).sort()).toEqual([null, 'VP of Outreach'].sort());

    const members = (await (await call('admin', 'GET', `/${ORG}/members`)).json()) as any;
    expect(members.members.find((m: any) => m.id === USERS.editor.id).title).toBe('VP of Outreach');

    // Not a member of this org, and an admin of another can't title them here.
    expect(
      (await call('admin', 'PUT', `/${ORG}/members/${USERS.stranger.id}/title`, { title: 'X' }))
        .status,
    ).toBe(404);
    expect(
      (
        await call('admin', 'PUT', `/${ORG}/members/${USERS.editor.id}/title`, {
          title: 'x'.repeat(41),
        })
      ).status,
    ).toBe(400);
  });
});
