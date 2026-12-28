/**
 * PATCH /users/me/profile — the picture half (LOOP-253, Edit Profile Picture).
 *
 * The three saves the picture screen makes, and the guarantee the ticket asks
 * for: a picture change must not touch bio or majors.
 *
 *   - multipart `photo` → stored in R2, profile_photo_url set, Bevo kept
 *   - { avatar_config, profile_photo_url: null } → Bevo set, photo cleared
 *   - { avatar_config: null, profile_photo_url: null, avatar: null } → nothing
 *
 * Plus the one thing that must be refused: a client setting profile_photo_url
 * to an arbitrary string, which would skip the upload's type and size checks.
 *
 * Real Hono handlers against a real SQLite DB built from schema.sql, through
 * the same D1 shim as the other route tests; R2 is a recording fake. Skips
 * below Node 22 (node:sqlite), same as its siblings.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { userRoutes } from '../../src/routes/users.worker';
import type { Env } from '../../src/worker';

let DatabaseSync: (new (path: string) => any) | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const JWT_SECRET = 'test-secret';
const EMAIL = 'mwalker@utexas.edu';
const BEVO = { palette: 'cyan', pattern: 'stars', hat: 'cap', background: 'mint' };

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
    const result = this.db.prepare(this.sql).run(...this.params);
    return {
      meta: {
        last_row_id: Number(result.lastInsertRowid ?? 0),
        changes: Number(result.changes ?? 0),
      },
    };
  }
}

class SqliteD1 {
  constructor(private readonly db: any) {}
  prepare(sql: string): SqliteD1Statement {
    return new SqliteD1Statement(this.db, sql);
  }
  async batch(statements: SqliteD1Statement[]): Promise<unknown[]> {
    const out: unknown[] = [];
    for (const s of statements) out.push(await s.run());
    return out;
  }
}

class FakeR2Bucket {
  readonly puts: { key: string }[] = [];
  async put(key: string): Promise<null> {
    this.puts.push({ key });
    return null;
  }
}

async function signJwt(email: string): Promise<string> {
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload = {
    email,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 60,
  };
  const headerB64 = btoa(JSON.stringify(header)).replace(/=/g, '');
  const payloadB64 = btoa(JSON.stringify(payload)).replace(/=/g, '');
  const signingInput = `${headerB64}.${payloadB64}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(JWT_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput));
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(signature))).replace(/=/g, '');
  return `${signingInput}.${sigB64}`;
}

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('Edit Profile Picture saves (LOOP-253)', () => {
  let db: any;
  let env: Env;
  let bucket: FakeR2Bucket;

  const patchJson = async (body: unknown) =>
    userRoutes.request(
      'http://longhorn-loop.test/me/profile',
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${await signJwt(EMAIL)}`,
        },
        body: JSON.stringify(body),
      },
      env,
    );

  const patchPhoto = async (file: File | null, field: 'photo' | 'cover' = 'photo') => {
    const form = new FormData();
    if (file) form.append(field, file);
    return userRoutes.request(
      'http://longhorn-loop.test/me/profile',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${await signJwt(EMAIL)}` },
        body: form,
      },
      env,
    );
  };

  const row = () =>
    db
      .prepare(
        'SELECT avatar, avatar_config, profile_photo_url, cover_photo_url, bio FROM users WHERE email = ?',
      )
      .get(EMAIL);
  const majors = () =>
    db
      .prepare('SELECT major FROM user_majors WHERE user_id = 1')
      .all()
      .map((r: { major: string }) => r.major);

  beforeEach(() => {
    db = new DatabaseSync!(':memory:');
    db.exec(readFileSync(join(__dirname, '..', '..', 'schema.sql'), 'utf-8'));
    // A user with everything set, so each test can show what it did and didn't
    // touch: an old photo over a saved Bevo, a legacy preset, a bio, a major.
    db.exec(
      `INSERT INTO users (id, email, first_name, last_name, avatar, avatar_config, profile_photo_url, bio)
       VALUES (1, '${EMAIL}', 'M', 'W', 3, '{"palette":"pink","pattern":"none","hat":"none"}',
               'https://cdn.example.test/users/avatars/1/old.jpg', 'Keep me.')`,
    );
    db.exec(`INSERT INTO user_majors (user_id, major) VALUES (1, 'Economics')`);

    bucket = new FakeR2Bucket();
    env = {
      DB: new SqliteD1(db) as unknown as D1Database,
      JWT_SECRET,
      EVENT_IMAGES: bucket as unknown as R2Bucket,
      EVENT_IMAGE_PUBLIC_BASE_URL: 'https://cdn.example.test',
    } as Env;
  });

  it('uploads a photo to R2 and points profile_photo_url at it', async () => {
    const res = await patchPhoto(
      new File([new Uint8Array([1, 2, 3])], 'me.png', { type: 'image/png' }),
    );

    expect(res.status).toBe(200);
    expect(bucket.puts).toHaveLength(1);
    expect(bucket.puts[0].key).toMatch(/^users\/avatars\/1\/.+\.png$/);
    const after = row();
    expect(after.profile_photo_url).toBe(`https://cdn.example.test/${bucket.puts[0].key}`);
    expect((await res.json()).profile_photo_url).toBe(after.profile_photo_url);
  });

  it('keeps the saved Bevo under a new photo, so removing the photo has a fallback', async () => {
    await patchPhoto(new File([new Uint8Array([1])], 'me.jpg', { type: 'image/jpeg' }));
    expect(JSON.parse(row().avatar_config).palette).toBe('pink');
  });

  it('rejects a multipart PATCH with no photo, or a non-image', async () => {
    expect((await patchPhoto(null)).status).toBe(400);
    const pdf = await patchPhoto(
      new File([new Uint8Array([1])], 'cv.pdf', { type: 'application/pdf' }),
    );
    expect(pdf.status).toBe(400);
    expect((await pdf.json()).error).toBe('INVALID_PHOTO');
    expect(bucket.puts).toHaveLength(0);
  });

  it('saves a Bevo and clears the photo that would otherwise hide it', async () => {
    const res = await patchJson({ avatar_config: BEVO, profile_photo_url: null });

    expect(res.status).toBe(200);
    const after = row();
    expect(JSON.parse(after.avatar_config)).toEqual(BEVO);
    expect(after.profile_photo_url).toBeNull();
  });

  it('normalizes a malformed Bevo rather than storing it raw', async () => {
    await patchJson({ avatar_config: { palette: 'plaid', hat: 'crown', background: '#000' } });
    expect(JSON.parse(row().avatar_config)).toEqual({
      palette: 'orange',
      pattern: 'none',
      hat: 'none',
      background: 'cream',
    });
  });

  it('"Remove current picture" leaves no photo, no Bevo and no preset', async () => {
    const res = await patchJson({ avatar_config: null, profile_photo_url: null, avatar: null });

    expect(res.status).toBe(200);
    const after = row();
    expect(after.profile_photo_url).toBeNull();
    expect(after.avatar_config).toBeNull();
    expect(after.avatar).toBeNull();
  });

  it('refuses to SET profile_photo_url from JSON — only the upload may', async () => {
    const res = await patchJson({ profile_photo_url: 'https://evil.example/x.png' });

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('INVALID_PROFILE_PHOTO_URL');
    expect(row().profile_photo_url).toBe('https://cdn.example.test/users/avatars/1/old.jpg');
  });

  it('uploads a cover photo to its own prefix and leaves the picture alone', async () => {
    const res = await patchPhoto(
      new File([new Uint8Array([1])], 'tower.png', { type: 'image/png' }),
      'cover',
    );

    expect(res.status).toBe(200);
    expect(bucket.puts[0].key).toMatch(/^users\/covers\/1\/.+\.png$/);
    const after = row();
    expect(after.cover_photo_url).toBe(`https://cdn.example.test/${bucket.puts[0].key}`);
    expect(after.profile_photo_url).toBe('https://cdn.example.test/users/avatars/1/old.jpg');

    const seen = await userRoutes.request(
      'http://longhorn-loop.test/1/profile',
      { headers: { Authorization: `Bearer ${await signJwt(EMAIL)}` } },
      env,
    );
    expect((await seen.json()).user.cover_photo_url).toBe(after.cover_photo_url);
  });

  it('removes a cover photo, and refuses to SET one from JSON', async () => {
    await patchPhoto(new File([new Uint8Array([1])], 'a.png', { type: 'image/png' }), 'cover');
    const set = await patchJson({ cover_photo_url: 'https://evil.example/x.png' });
    expect(set.status).toBe(400);
    expect(row().cover_photo_url).toMatch(/users\/covers\/1\//);

    expect((await patchJson({ cover_photo_url: null })).status).toBe(200);
    expect(row().cover_photo_url).toBeNull();
  });

  it('never touches bio or majors, whichever save it is', async () => {
    await patchPhoto(new File([new Uint8Array([1])], 'me.png', { type: 'image/png' }));
    await patchJson({ avatar_config: BEVO, profile_photo_url: null });
    await patchJson({ avatar_config: null, profile_photo_url: null, avatar: null });

    expect(row().bio).toBe('Keep me.');
    expect(majors()).toEqual(['Economics']);
  });
});
