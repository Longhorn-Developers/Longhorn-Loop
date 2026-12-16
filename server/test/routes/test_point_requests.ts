/**
 * Point requests with photo proof (LOOP-373), through the real Worker app
 * against SQLite built from schema.sql (harness.ts), with an in-memory R2.
 *
 * Pins: which events are requestable (photo-proof, or a missed check-in on an
 * RSVP), photo required for photo-proof only, one request per member per
 * event, the review queue and decisions are the org team's (never your own),
 * approval writes the ledger once, the member is notified, and the photo is
 * served only to the requester and the team -- under the org's prefix, with
 * the R2 key never in a response.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_POINT_REQUEST_PHOTOS } from '../../../shared/orgPhotos';
import worker from '../../src/worker';
import {
  createHarness,
  DatabaseSync,
  hoursFromNow,
  seedUsers,
  signJwt,
  type Harness,
} from './harness';

const ORG = 900;
const OTHER_ORG = 901;
const SERVICE = 40; // past, photo-proof
const GM = 41; // past, auto-checkin
const FUTURE_SERVICE = 42; // not over yet
const PLAIN = 43; // past, no category
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
  rival: { id: 3, email: 'rival@utexas.edu' },
  member: { id: 4, email: 'member@utexas.edu' },
  other: { id: 5, email: 'other@utexas.edu' }, // another member
  outsider: { id: 6, email: 'outsider@utexas.edu' },
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

/** Just enough of R2 for put / get / delete. */
function fakeBucket() {
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  return {
    objects,
    async put(key: string, bytes: Uint8Array, opts: { httpMetadata?: { contentType?: string } }) {
      objects.set(key, { bytes, contentType: opts.httpMetadata?.contentType ?? '' });
    },
    async get(key: string) {
      const o = objects.get(key);
      return o ? { body: o.bytes, httpMetadata: { contentType: o.contentType } } : null;
    },
    async delete(key: string) {
      objects.delete(key);
    },
  };
}

describeOrSkip('point requests (LOOP-373)', () => {
  let h: Harness;
  let bucket: ReturnType<typeof fakeBucket>;

  beforeEach(async () => {
    h = createHarness();
    bucket = fakeBucket();
    (h.env as unknown as { EVENT_IMAGES: unknown }).EVENT_IMAGES = bucket;
    seedUsers(h.db, U);
    h.db
      .prepare('INSERT INTO organizations (id, name) VALUES (?, ?), (?, ?)')
      .run(ORG, 'AIAA', OTHER_ORG, 'Other');
    h.db
      .prepare(
        `INSERT INTO org_members (org_id, user_id, role) VALUES
           (?, ?, 'admin'), (?, ?, 'editor'), (?, ?, 'admin')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id, OTHER_ORG, U.rival.id);
    h.db
      .prepare(
        `INSERT INTO org_memberships (org_id, user_id, source) VALUES
           (?, ?, 'officer'), (?, ?, 'officer'), (?, ?, 'open'), (?, ?, 'open')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id, ORG, U.member.id, ORG, U.other.id);

    expect(
      (await h.json(U.admin.email, 'PATCH', `/orgs/${ORG}/points/settings`, { enabled: true }))
        .status,
    ).toBe(200);
    const cat = (name: string) =>
      h.db
        .prepare('SELECT id FROM org_point_categories WHERE org_id = ? AND name = ?')
        .get(ORG, name).id;
    const insert = h.db.prepare(
      `INSERT INTO events (id, source, source_event_id, title, start_datetime, end_datetime,
                           host_organization_id, point_category_id)
       VALUES (?, 'user_created', ?, ?, ?, ?, ?, ?)`,
    );
    insert.run(
      SERVICE,
      'e40',
      'Food bank',
      hoursFromNow(-30),
      hoursFromNow(-27),
      ORG,
      cat('Service & volunteering'),
    );
    insert.run(GM, 'e41', 'GM', hoursFromNow(-30), hoursFromNow(-29), ORG, cat('General meetings'));
    insert.run(
      FUTURE_SERVICE,
      'e42',
      'Cleanup',
      hoursFromNow(24),
      hoursFromNow(26),
      ORG,
      cat('Service & volunteering'),
    );
    insert.run(PLAIN, 'e43', 'Mixer', hoursFromNow(-30), hoursFromNow(-29), ORG, null);
    h.db
      .prepare(`INSERT INTO event_rsvps (user_id, event_id, status) VALUES (?, ?, 'going')`)
      .run(U.member.id, GM);
  });

  /** Multipart POST, which harness.call doesn't do. */
  async function submit(
    who: { email: string },
    fields: Record<string, string>,
    photo?: { type: string; size?: number },
  ) {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    if (photo) {
      form.set(
        'photo',
        new File([new Uint8Array(photo.size ?? 16)], 'proof.jpg', { type: photo.type }),
      );
    }
    const res = await worker.fetch(
      new Request(`http://longhorn-loop.test/orgs/${ORG}/point-requests`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${await signJwt(who.email)}` },
        body: form,
      }),
      h.env,
    );
    return { status: res.status, body: await res.json() };
  }
  const photoFetch = async (who: { email: string } | null, id: number) =>
    worker.fetch(
      new Request(`http://longhorn-loop.test/orgs/${ORG}/point-requests/${id}/photo`, {
        headers: who ? { Authorization: `Bearer ${await signJwt(who.email)}` } : {},
      }),
      h.env,
    );
  const ledger = () =>
    h.db.prepare('SELECT user_id, event_id, points, source FROM org_point_ledger').all();

  it('lists photo-proof events and missed check-ins, nothing else', async () => {
    const res = await h.json(U.member.email, 'GET', `/orgs/${ORG}/me/point-requestable`);
    expect(res.status).toBe(200);
    expect(
      res.body.events.map((e: { event: { id: number }; kind: string; photo_required: boolean }) => [
        e.event.id,
        e.kind,
        e.photo_required,
      ]),
    ).toEqual(
      expect.arrayContaining([
        [SERVICE, 'photo_proof', true],
        [GM, 'missed_checkin', false],
      ]),
    );
    expect(res.body.events).toHaveLength(2);

    // No RSVP, so the GM isn't a missed check-in for them.
    const other = await h.json(U.other.email, 'GET', `/orgs/${ORG}/me/point-requestable`);
    expect(other.body.events.map((e: { event: { id: number } }) => e.event.id)).toEqual([SERVICE]);

    // Checked in after all: no longer requestable.
    h.db
      .prepare(`INSERT INTO event_attendance (event_id, user_id, method) VALUES (?, ?, 'manual')`)
      .run(GM, U.member.id);
    const after = await h.json(U.member.email, 'GET', `/orgs/${ORG}/me/point-requestable`);
    expect(after.body.events.map((e: { event: { id: number } }) => e.event.id)).toEqual([SERVICE]);

    expect(
      (await h.json(U.outsider.email, 'GET', `/orgs/${ORG}/me/point-requestable`)).status,
    ).toBe(403);
  });

  it('requires a photo for photo-proof only, stores it under the org, and allows one request', async () => {
    const noPhoto = await submit(U.member, { event_id: String(SERVICE) });
    expect(noPhoto.status).toBe(400);
    expect(noPhoto.body.fields.photo).toBeDefined();

    const tooBig = await submit(
      U.member,
      { event_id: String(SERVICE) },
      { type: 'image/jpeg', size: 11 * 1024 * 1024 },
    );
    expect(tooBig.body.fields.photo).toMatch(/10 MB/);
    const notImage = await submit(U.member, { event_id: String(SERVICE) }, { type: 'text/plain' });
    expect(notImage.status).toBe(400);

    const ok = await submit(
      U.member,
      { event_id: String(SERVICE), reason: 'Sorted cans for 3h' },
      { type: 'image/jpeg' },
    );
    expect(ok.status).toBe(201);
    expect(ok.body.request).toMatchObject({
      kind: 'photo_proof',
      points: 30,
      status: 'pending',
      has_photo: true,
      reason: 'Sorted cans for 3h',
    });
    const [key] = [...bucket.objects.keys()];
    expect(key).toMatch(new RegExp(`^orgs/${ORG}/point-requests/[0-9a-f-]{36}\\.jpg$`));
    expect(JSON.stringify(ok.body)).not.toContain(key);

    const again = await submit(U.member, { event_id: String(SERVICE) }, { type: 'image/jpeg' });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('ALREADY_REQUESTED');

    // Missed check-in: JSON, no photo needed.
    const missed = await h.json(U.member.email, 'POST', `/orgs/${ORG}/point-requests`, {
      event_id: GM,
    });
    expect(missed.status).toBe(201);
    expect(missed.body.request.kind).toBe('missed_checkin');

    for (const id of [FUTURE_SERVICE, PLAIN]) {
      const res = await h.json(U.member.email, 'POST', `/orgs/${ORG}/point-requests`, {
        event_id: id,
      });
      expect(res.body.error).toBe('NOT_REQUESTABLE');
    }
  });

  it('lets the team review, never your own, and approval awards once', async () => {
    const { body } = await submit(U.member, { event_id: String(SERVICE) }, { type: 'image/png' });
    const id = body.request.id;

    const queue = await h.json(U.editor.email, 'GET', `/orgs/${ORG}/point-requests`);
    expect(queue.status).toBe(200);
    expect(queue.body.counts).toEqual({ pending: 1, approved: 0, declined: 0 });
    expect(queue.body.requests[0].user.id).toBe(U.member.id);
    expect(queue.body.requests[0].photo_url).toBe(`/orgs/${ORG}/point-requests/${id}/photo`);

    for (const who of [U.member, U.rival, U.outsider]) {
      expect((await h.json(who.email, 'GET', `/orgs/${ORG}/point-requests`)).status).toBe(403);
      expect(
        (
          await h.json(who.email, 'PATCH', `/orgs/${ORG}/point-requests/${id}`, {
            status: 'approved',
          })
        ).status,
      ).toBe(403);
    }

    const approve = await h.json(U.editor.email, 'PATCH', `/orgs/${ORG}/point-requests/${id}`, {
      status: 'approved',
    });
    expect(approve.status).toBe(200);
    expect(approve.body.points_awarded).toBe(30);
    expect(approve.body.request).toMatchObject({ status: 'approved', reviewed_by: U.editor.id });
    const twice = await h.json(U.admin.email, 'PATCH', `/orgs/${ORG}/point-requests/${id}`, {
      status: 'approved',
    });
    expect(twice.status).toBe(409);
    expect(ledger()).toEqual([
      { user_id: U.member.id, event_id: SERVICE, points: 30, source: 'request' },
    ]);

    const note = h.db
      .prepare(
        `SELECT user_id, subtitle FROM notifications WHERE type = 'org_point_request_decided'`,
      )
      .all();
    expect(note).toEqual([
      { user_id: U.member.id, subtitle: expect.stringMatching(/approved \(\+30 pts\)/) },
    ]);

    const mine = await h.json(U.member.email, 'GET', `/orgs/${ORG}/me/points`);
    expect(mine.body.points).toBe(30);
  });

  it('tells the officers -- admins and editors, never the requester -- about a new request', async () => {
    const newRequestNotes = () =>
      h.db
        .prepare(
          `SELECT user_id, title, subtitle, event_id, org_id FROM notifications
            WHERE type = 'org_point_request' ORDER BY user_id`,
        )
        .all();

    expect(
      (await submit(U.member, { event_id: String(SERVICE) }, { type: 'image/png' })).status,
    ).toBe(201);
    expect(newRequestNotes()).toEqual(
      [U.admin.id, U.editor.id].map((userId) => ({
        user_id: userId,
        title: 'AIAA',
        subtitle: 'Member Test requested points for Food bank',
        event_id: SERVICE,
        org_id: ORG,
      })),
    );

    // An officer's own request reaches the other officers only.
    h.db
      .prepare(`INSERT INTO event_rsvps (user_id, event_id, status) VALUES (?, ?, 'going')`)
      .run(U.editor.id, GM);
    h.db.exec(`DELETE FROM notifications`);
    expect(
      (await h.json(U.editor.email, 'POST', `/orgs/${ORG}/point-requests`, { event_id: GM }))
        .status,
    ).toBe(201);
    expect(newRequestNotes().map((n: any) => n.user_id)).toEqual([U.admin.id]);

    // A refused submission notifies nobody.
    h.db.exec(`DELETE FROM notifications`);
    await submit(U.member, { event_id: String(SERVICE) }, { type: 'image/png' });
    expect(newRequestNotes()).toEqual([]);
  });

  it('refuses reviewing your own request and declines without points', async () => {
    h.db
      .prepare(`INSERT INTO event_rsvps (user_id, event_id, status) VALUES (?, ?, 'going')`)
      .run(U.editor.id, GM);
    const own = await h.json(U.editor.email, 'POST', `/orgs/${ORG}/point-requests`, {
      event_id: GM,
    });
    expect(own.status).toBe(201);
    const self = await h.json(
      U.editor.email,
      'PATCH',
      `/orgs/${ORG}/point-requests/${own.body.request.id}`,
      {
        status: 'approved',
      },
    );
    expect(self.status).toBe(403);
    expect(self.body.error).toBe('CANNOT_REVIEW_OWN_REQUEST');

    const decline = await h.json(
      U.admin.email,
      'PATCH',
      `/orgs/${ORG}/point-requests/${own.body.request.id}`,
      {
        status: 'declined',
      },
    );
    expect(decline.body).toMatchObject({ points_awarded: 0, request: { status: 'declined' } });
    expect(ledger()).toEqual([]);
  });

  it('serves the photo to the requester and the team only', async () => {
    const { body } = await submit(U.member, { event_id: String(SERVICE) }, { type: 'image/webp' });
    const id = body.request.id;

    for (const who of [U.member, U.editor, U.admin]) {
      const res = await photoFetch(who, id);
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toBe('image/webp');
      expect(res.headers.get('Cache-Control')).toMatch(/^private/);
    }
    for (const who of [U.other, U.rival, U.outsider]) {
      expect((await photoFetch(who, id)).status).toBe(404);
    }
    expect((await photoFetch(null, id)).status).toBe(401);
  });

  // ---- Several photos (migration 0046) ----

  /** Multipart POST with `count` repeated `photos` parts. */
  async function submitMany(who: { email: string }, eventId: number, count: number) {
    const form = new FormData();
    form.set('event_id', String(eventId));
    for (let i = 0; i < count; i++) {
      form.append('photos', new File([new Uint8Array(8 + i)], `p${i}.png`, { type: 'image/png' }));
    }
    const res = await worker.fetch(
      new Request(`http://longhorn-loop.test/orgs/${ORG}/point-requests`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${await signJwt(who.email)}` },
        body: form,
      }),
      h.env,
    );
    return { status: res.status, body: await res.json() };
  }
  const fetchPath = async (who: { email: string } | null, path: string) =>
    worker.fetch(
      new Request(`http://longhorn-loop.test${path}`, {
        headers: who ? { Authorization: `Bearer ${await signJwt(who.email)}` } : {},
      }),
      h.env,
    );

  it('stores up to MAX_POINT_REQUEST_PHOTOS in order and lists them all', async () => {
    const res = await submitMany(U.member, SERVICE, MAX_POINT_REQUEST_PHOTOS);
    expect(res.status).toBe(201);
    const request = res.body.request;
    expect(request.photos).toHaveLength(MAX_POINT_REQUEST_PHOTOS);
    // Response shape: an id and an API path per photo, never an R2 key.
    for (const p of request.photos) {
      expect(p).toEqual({
        id: expect.any(Number),
        url: `/orgs/${ORG}/point-requests/${request.id}/photos/${p.id}`,
      });
    }
    // Stored keys end in the file extension; no URL in the response does.
    expect(JSON.stringify(res.body)).not.toContain('.png');
    // Back-compat: has_photo / photo_url still describe the first photo.
    expect(request.has_photo).toBe(true);
    expect(request.photo_url).toBe(`/orgs/${ORG}/point-requests/${request.id}/photo`);
    expect(bucket.objects.size).toBe(MAX_POINT_REQUEST_PHOTOS);

    const rows = h.db
      .prepare(
        'SELECT position, r2_key FROM org_point_request_photos WHERE request_id = ? ORDER BY position',
      )
      .all(request.id);
    expect(rows.map((r: { position: number }) => r.position)).toEqual([0, 1, 2, 3]);
    const legacy = h.db
      .prepare('SELECT photo_key FROM org_point_requests WHERE id = ?')
      .get(request.id).photo_key;
    expect(legacy).toBe(rows[0].r2_key);

    // Order is the order sent: photo n is the (8 + n)-byte file.
    for (const [i, p] of request.photos.entries()) {
      const photo = await fetchPath(U.admin, p.url);
      expect(photo.status).toBe(200);
      expect((await photo.arrayBuffer()).byteLength).toBe(8 + i);
    }

    // The team's queue carries the same set.
    const queue = await h.json(U.admin.email, 'GET', `/orgs/${ORG}/point-requests`);
    expect(queue.body.requests[0].photos).toEqual(request.photos);
  });

  it('refuses more than MAX_POINT_REQUEST_PHOTOS before storing anything', async () => {
    const res = await submitMany(U.member, SERVICE, MAX_POINT_REQUEST_PHOTOS + 1);
    expect(res.status).toBe(400);
    expect(res.body.fields.photos).toBe(`Add up to ${MAX_POINT_REQUEST_PHOTOS} photos`);
    expect(bucket.objects.size).toBe(0);
    expect(h.db.prepare('SELECT COUNT(*) AS c FROM org_point_requests').get().c).toBe(0);
  });

  it('a request with no photo has an empty photos list', async () => {
    const res = await h.json(U.member.email, 'POST', `/orgs/${ORG}/point-requests`, {
      event_id: GM,
    });
    expect(res.status).toBe(201);
    expect(res.body.request).toMatchObject({ photos: [], has_photo: false, photo_url: null });
  });

  it('serves each photo only to the requester and the team, and only under its own request', async () => {
    const mine = (await submitMany(U.member, SERVICE, 2)).body.request;
    const theirs = (await submitMany(U.other, SERVICE, 1)).body.request;
    const url = mine.photos[1].url;

    for (const who of [U.member, U.editor, U.admin]) {
      expect((await fetchPath(who, url)).status).toBe(200);
    }
    for (const who of [U.other, U.rival, U.outsider]) {
      expect((await fetchPath(who, url)).status).toBe(404);
    }
    expect((await fetchPath(null, url)).status).toBe(401);

    // Another request's photo id under this request's path: not found, even
    // for the team, so ids can't be walked across requests.
    const crossed = `/orgs/${ORG}/point-requests/${mine.id}/photos/${theirs.photos[0].id}`;
    expect((await fetchPath(U.admin, crossed)).status).toBe(404);
  });

  it('serves a pre-0046 row (legacy key, no child rows) as photo 0', async () => {
    const { body } = await submit(U.member, { event_id: String(SERVICE) }, { type: 'image/webp' });
    const id = body.request.id;
    h.db.prepare('DELETE FROM org_point_request_photos WHERE request_id = ?').run(id);

    const queue = await h.json(U.admin.email, 'GET', `/orgs/${ORG}/point-requests`);
    expect(queue.body.requests[0].photos).toEqual([
      { id: 0, url: `/orgs/${ORG}/point-requests/${id}/photos/0` },
    ]);
    expect((await fetchPath(U.admin, `/orgs/${ORG}/point-requests/${id}/photos/0`)).status).toBe(
      200,
    );
  });

  it('drops the photo rows with the request (ON DELETE CASCADE)', async () => {
    const { body } = await submitMany(U.member, SERVICE, 3);
    h.db.exec('PRAGMA foreign_keys = ON');
    h.db.prepare('DELETE FROM org_point_requests WHERE id = ?').run(body.request.id);
    expect(h.db.prepare('SELECT COUNT(*) AS c FROM org_point_request_photos').get().c).toBe(0);
  });
});
