/**
 * Org files library (LOOP-364), through the real Worker app against SQLite
 * built from schema.sql (harness.ts), with an in-memory R2.
 *
 * Pins the ticket's "done when": a non-member can't download a Members file
 * even with its id. Also: the list is filtered by the caller's audience
 * (public / members / officers), uploads are the officer team's and are
 * checked against the MIME allowlist and the 25 MB cap, the R2 key stays under
 * orgs/{orgId}/files/ and never appears in a response, and moving a file to a
 * narrower audience revokes access on the very next download.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import worker from '../../src/worker';
import { MAX_ORG_FILE_BYTES, resolveOrgFileMime } from '../../../shared/orgFiles';
import { contentDisposition } from '../../src/routes/orgFiles.worker';
import { createHarness, DatabaseSync, seedUsers, signJwt, type Harness } from './harness';

const ORG = 700;
const OTHER_ORG = 701;
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
  member: { id: 3, email: 'member@utexas.edu' },
  outsider: { id: 4, email: 'outsider@utexas.edu' },
  rival: { id: 5, email: 'rival@utexas.edu' }, // officer of another org
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

function fakeBucket() {
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  return {
    objects,
    async put(key: string, bytes: ArrayBuffer, opts: { httpMetadata?: { contentType?: string } }) {
      objects.set(key, {
        bytes: new Uint8Array(bytes),
        contentType: opts.httpMetadata?.contentType ?? '',
      });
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

describe('org file MIME rules (LOOP-364)', () => {
  it('takes the declared type when it is allowlisted, the extension when it is octet-stream', () => {
    expect(resolveOrgFileMime('application/pdf', 'x.pdf')).toBe('application/pdf');
    expect(resolveOrgFileMime('application/octet-stream', 'Deck.KEY')).toBe(
      'application/vnd.apple.keynote',
    );
    expect(resolveOrgFileMime('', 'roster.csv')).toBe('text/csv');
    expect(resolveOrgFileMime('application/x-msdownload', 'setup.pdf')).toBeNull();
    expect(resolveOrgFileMime('application/octet-stream', 'setup.exe')).toBeNull();
    expect(resolveOrgFileMime('text/html', 'page.html')).toBeNull();
  });

  it('builds a header-safe Content-Disposition', () => {
    expect(contentDisposition('Fall "GM" slides.pdf')).toBe(
      `attachment; filename="Fall _GM_ slides.pdf"; filename*=UTF-8''Fall%20%22GM%22%20slides.pdf`,
    );
  });
});

describeOrSkip('org files library (LOOP-364)', () => {
  let h: Harness;
  let bucket: ReturnType<typeof fakeBucket>;

  beforeEach(() => {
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
           (?, ?, 'officer'), (?, ?, 'officer'), (?, ?, 'open')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id, ORG, U.member.id);
  });

  async function upload(
    who: { email: string },
    fields: Record<string, string>,
    file?: { name: string; type: string; size?: number },
    orgId = ORG,
  ) {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    if (file) {
      form.set(
        'file',
        new File([new Uint8Array(file.size ?? 32).fill(7)], file.name, { type: file.type }),
      );
    }
    const res = await worker.fetch(
      new Request(`http://longhorn-loop.test/orgs/${orgId}/files`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${await signJwt(who.email)}` },
        body: form,
      }),
      h.env,
    );
    return { status: res.status, body: await res.json() };
  }
  const download = async (who: { email: string } | null, id: number) =>
    worker.fetch(
      new Request(`http://longhorn-loop.test/orgs/${ORG}/files/${id}/download`, {
        headers: who ? { Authorization: `Bearer ${await signJwt(who.email)}` } : {},
      }),
      h.env,
    );
  const pdf = { name: 'Fall GM.pdf', type: 'application/pdf' };

  async function seedThree() {
    const pub = await upload(U.editor, { audience: 'public' }, pdf);
    const mem = await upload(U.editor, { audience: 'members', name: 'Dues form' }, pdf);
    const off = await upload(
      U.admin,
      { audience: 'officers' },
      { name: 'budget.xlsx', type: 'application/octet-stream' },
    );
    for (const r of [pub, mem, off]) expect(r.status).toBe(201);
    return { pub: pub.body.file.id, mem: mem.body.file.id, off: off.body.file.id };
  }

  it('uploads under the org prefix, derives kind, and never returns the key', async () => {
    const res = await upload(U.editor, { audience: 'public' }, pdf);
    expect(res.status).toBe(201);
    expect(res.body.file).toMatchObject({
      name: 'Fall GM.pdf',
      mime: 'application/pdf',
      kind: 'pdf',
      audience: 'public',
      size_bytes: 32,
      download_url: `/orgs/${ORG}/files/${res.body.file.id}/download`,
      uploaded_by: { id: U.editor.id, name: 'Editor Test' },
    });
    const [key] = [...bucket.objects.keys()];
    expect(key).toMatch(new RegExp(`^orgs/${ORG}/files/[0-9a-f-]{36}$`));
    expect(JSON.stringify(res.body)).not.toContain(key);
  });

  it('defaults audience to members, and takes a slides kind from the extension', async () => {
    const res = await upload(U.editor, {}, { name: 'Deck.key', type: 'application/octet-stream' });
    expect(res.body.file).toMatchObject({
      audience: 'members',
      kind: 'slides',
      mime: 'application/vnd.apple.keynote',
    });
  });

  it('rejects non-officers, disallowed types, oversize files and bad fields', async () => {
    expect((await upload(U.member, {}, pdf)).status).toBe(403);
    expect((await upload(U.rival, {}, pdf)).status).toBe(403);
    const exe = await upload(U.editor, {}, { name: 'x.exe', type: 'application/x-msdownload' });
    expect(exe.status).toBe(400);
    expect(exe.body.fields.file).toBeTruthy();
    const big = await upload(U.editor, {}, { ...pdf, size: MAX_ORG_FILE_BYTES + 1 });
    expect(big.body.fields.file).toMatch(/25 MB/);
    expect(
      (await upload(U.editor, { audience: 'everyone' }, pdf)).body.fields.audience,
    ).toBeTruthy();
    expect((await upload(U.editor, {})).body.fields.file).toBeTruthy();
    expect(bucket.objects.size).toBe(0);
  });

  it('filters the list by the viewer audience', async () => {
    const ids = await seedThree();
    const list = async (who: { email: string } | null) =>
      (await h.json(who?.email ?? null, 'GET', `/orgs/${ORG}/files`)).body;

    const officer = await list(U.editor);
    expect(officer.files.map((f: any) => f.id).sort()).toEqual([ids.pub, ids.mem, ids.off].sort());
    expect(officer).toMatchObject({ viewer_audience: 'officer', can_manage: true });
    expect(officer.counts).toMatchObject({ all: 3, pdf: 2, other: 1 });

    const member = await list(U.member);
    expect(member.files.map((f: any) => f.id).sort()).toEqual([ids.pub, ids.mem].sort());
    expect(member.files[0].uploaded_by).toBeUndefined();
    expect(member.can_manage).toBe(false);

    expect((await list(U.outsider)).files.map((f: any) => f.id)).toEqual([ids.pub]);
    expect((await list(null)).files.map((f: any) => f.id)).toEqual([ids.pub]);
    // Officer of ANOTHER org is a stranger here.
    expect((await list(U.rival)).files.map((f: any) => f.id)).toEqual([ids.pub]);

    const filtered = await h.json(U.admin.email, 'GET', `/orgs/${ORG}/files?kind=pdf&q=dues`);
    expect(filtered.body.files.map((f: any) => f.id)).toEqual([ids.mem]);
    expect((await h.json(U.admin.email, 'GET', `/orgs/${ORG}/files?kind=zip`)).status).toBe(400);
    expect((await h.json(null, 'GET', `/orgs/9999/files`)).status).toBe(404);
  });

  it("won't let a non-member download a Members file even with its id", async () => {
    const ids = await seedThree();
    expect((await download(U.outsider, ids.mem)).status).toBe(404);
    expect((await download(null, ids.mem)).status).toBe(404);
    expect((await download(U.rival, ids.mem)).status).toBe(404);
    expect((await download(U.member, ids.off)).status).toBe(404);

    const ok = await download(U.member, ids.mem);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('Content-Type')).toBe('application/pdf');
    expect(ok.headers.get('Content-Disposition')).toContain('filename="Dues form"');
    expect(ok.headers.get('Cache-Control')).toBe('private, no-store');
    expect(new Uint8Array(await ok.arrayBuffer())[0]).toBe(7);

    expect((await download(null, ids.pub)).status).toBe(200);
    expect((await download(U.editor, ids.off)).status).toBe(200);
  });

  it('re-checks the audience on every download, so narrowing or leaving revokes access', async () => {
    const ids = await seedThree();
    expect((await download(U.member, ids.mem)).status).toBe(200);

    const patched = await h.json(U.editor.email, 'PATCH', `/orgs/${ORG}/files/${ids.mem}`, {
      audience: 'officers',
      name: '  Dues / 2026  ',
    });
    expect(patched.status).toBe(200);
    expect(patched.body.file).toMatchObject({ audience: 'officers', name: 'Dues 2026' });
    expect((await download(U.member, ids.mem)).status).toBe(404);

    // Leaving the org (the membership row goes) revokes Members files too.
    await h.json(U.editor.email, 'PATCH', `/orgs/${ORG}/files/${ids.mem}`, { audience: 'members' });
    expect((await download(U.member, ids.mem)).status).toBe(200);
    expect((await h.json(U.member.email, 'DELETE', `/orgs/${ORG}/membership`)).status).toBe(200);
    expect((await download(U.member, ids.mem)).status).toBe(404);
    expect((await download(U.member, ids.pub)).status).toBe(200);
  });

  it('lets the team rename and delete, nobody else', async () => {
    const ids = await seedThree();
    const path = `/orgs/${ORG}/files/${ids.pub}`;
    expect((await h.json(U.member.email, 'PATCH', path, { name: 'x' })).status).toBe(403);
    expect((await h.json(U.editor.email, 'PATCH', path, { audience: 'all' })).status).toBe(400);
    expect((await h.json(U.editor.email, 'PATCH', path, {})).status).toBe(400);
    expect((await h.json(U.rival.email, 'DELETE', path)).status).toBe(403);
    expect(
      (await h.json(U.editor.email, 'PATCH', `/orgs/${ORG}/files/99999`, { name: 'x' })).status,
    ).toBe(404);

    expect(bucket.objects.size).toBe(3);
    expect((await h.json(U.editor.email, 'DELETE', path)).body).toEqual({ removed: true });
    expect(bucket.objects.size).toBe(2);
    expect((await download(U.editor, ids.pub)).status).toBe(404);
    expect((await h.json(U.editor.email, 'DELETE', path)).status).toBe(404);
  });
});
