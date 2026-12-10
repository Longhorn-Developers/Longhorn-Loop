/**
 * Roster export (LOOP-374) through the real Worker app against SQLite built
 * from schema.sql (harness.ts).
 *
 * Pins: admin only; who=all|active|officers picks the right people; cols
 * picks and orders the columns; a hostile name is defused in the file; the
 * response is a CSV attachment; every export is logged; xlsx and pdf carry the
 * same rows with their own Content-Type and extension (LOOP-384).
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const ORG = 960;
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
  regular: { id: 3, email: 'regular@utexas.edu' },
  evil: { id: 4, email: 'evil@utexas.edu' },
  outsider: { id: 5, email: 'outsider@utexas.edu' },
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

/** Parse our own CSV back (no quoted newlines in these fixtures). */
const parse = (csv: string) =>
  csv
    .replace(/^\uFEFF/, '')
    .trimEnd()
    .split('\r\n')
    .map((line) =>
      line
        .match(/("([^"]|"")*"|[^,]*)(,|$)/g)!
        .slice(0, -1)
        .map((c) => c.replace(/,$/, '')),
    );

describeOrSkip('roster export (LOOP-374)', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    h.db.prepare("UPDATE users SET first_name = '=HYPERLINK(1)' WHERE id = ?").run(U.evil.id);
    h.db.prepare("UPDATE users SET year_classification = 'Junior' WHERE id = ?").run(U.regular.id);
    h.db
      .prepare('INSERT INTO user_majors (user_id, major) VALUES (?, ?), (?, ?)')
      .run(U.regular.id, 'Finance', U.regular.id, 'Economics');
    h.db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(ORG, 'Texas Robotics');
    h.db
      .prepare(
        `INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin'), (?, ?, 'editor')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id);
    h.db
      .prepare(
        `INSERT INTO org_memberships (org_id, user_id, source) VALUES
           (?, ?, 'officer'), (?, ?, 'officer'), (?, ?, 'open'), (?, ?, 'open')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id, ORG, U.regular.id, ORG, U.evil.id);
    // regular checked in to three recent events: Active.
    const ev = h.db.prepare(
      `INSERT INTO events (id, source, source_event_id, title, start_datetime, host_organization_id)
       VALUES (?, 'user_created', ?, 'GM', ?, ?)`,
    );
    for (const id of [1, 2, 3]) {
      ev.run(id, `e${id}`, hoursFromNow(-24 * id), ORG);
      h.db
        .prepare(`INSERT INTO event_attendance (event_id, user_id, method) VALUES (?, ?, 'qr')`)
        .run(id, U.regular.id);
    }
  });

  const exportAs = async (who: { email: string }, query = '') =>
    h.call(who.email, 'GET', `/orgs/${ORG}/export${query}`);

  it('is admin only', async () => {
    expect((await exportAs(U.editor)).status).toBe(403);
    expect((await exportAs(U.regular)).status).toBe(403);
    expect((await exportAs(U.outsider)).status).toBe(403);
    expect((await exportAs(U.admin, '?who=everyone')).status).toBe(400);
    expect((await exportAs(U.admin, '?cols=name,eid')).status).toBe(400);
    expect((await exportAs(U.admin, '?format=docx')).status).toBe(400);
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM org_export_log').get().n).toBe(0);
  });

  it('exports everyone as a CSV attachment and logs it', async () => {
    const res = await exportAs(U.admin);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('Content-Disposition')).toMatch(
      /^attachment; filename="texas-robotics-roster-\d{4}-\d{2}-\d{2}\.csv"/,
    );
    const rows = parse(await res.text());
    expect(rows[0]).toEqual([
      'First name',
      'Last name',
      'UT email',
      'Major',
      'Year',
      'Role',
      'Activity',
      'Points',
      'Tier',
      'Events attended',
    ]);
    expect(rows).toHaveLength(5);
    const byEmail = Object.fromEntries(rows.slice(1).map((r) => [r[2], r]));
    expect(byEmail['regular@utexas.edu']).toEqual([
      'Regular',
      'Test',
      'regular@utexas.edu',
      'Finance; Economics',
      'Junior',
      'Member',
      'Active',
      '',
      '',
      '3',
    ]);
    expect(byEmail['admin@utexas.edu'].slice(5, 7)).toEqual(['Admin', 'Inactive']);
    // The formula is shown as text.
    expect(byEmail['evil@utexas.edu'][0]).toBe("'=HYPERLINK(1)");

    expect(
      h.db.prepare('SELECT org_id, user_id, who, cols, row_count FROM org_export_log').all(),
    ).toEqual([
      {
        org_id: ORG,
        user_id: U.admin.id,
        who: 'all',
        cols: 'name,email,major_year,status,points_tier,events_attended',
        row_count: 4,
      },
    ]);
  });

  it('fills points and tier when the org runs points', async () => {
    h.db.prepare('INSERT INTO org_points_settings (org_id, enabled) VALUES (?, 1)').run(ORG);
    h.db
      .prepare(
        `INSERT INTO org_tiers (org_id, name, min_points) VALUES (?, 'Bronze', 0), (?, 'Gold', 50)`,
      )
      .run(ORG, ORG);
    h.db
      .prepare(
        `INSERT INTO org_point_ledger (org_id, user_id, event_id, points, source)
         VALUES (?, ?, 1, 60, 'checkin')`,
      )
      .run(ORG, U.regular.id);
    const rows = parse(await (await exportAs(U.admin, '?who=active&cols=points_tier')).text());
    expect(rows).toEqual([
      ['Points', 'Tier'],
      ['60', 'Gold'],
    ]);
  });

  it('filters by who and picks columns', async () => {
    const active = parse(await (await exportAs(U.admin, '?who=active&cols=email,name')).text());
    expect(active).toEqual([
      ['First name', 'Last name', 'UT email'],
      ['Regular', 'Test', 'regular@utexas.edu'],
    ]);
    const officers = parse(
      await (await exportAs(U.admin, '?who=officers&cols=email,status')).text(),
    );
    expect(
      officers
        .slice(1)
        .map((r) => r.join('|'))
        .sort(),
    ).toEqual(['admin@utexas.edu|Admin|Inactive', 'editor@utexas.edu|Editor|Inactive']);
  });

  it('exports the same rows as .xlsx and .pdf', async () => {
    const xlsx = await exportAs(U.admin, '?who=active&cols=name,email&format=xlsx');
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers.get('Content-Type')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect(xlsx.headers.get('Content-Disposition')).toMatch(
      /^attachment; filename="texas-robotics-roster-\d{4}-\d{2}-\d{2}\.xlsx"/,
    );
    const zip = new Uint8Array(await xlsx.arrayBuffer());
    // PK local header, and the sheet part is stored verbatim inside.
    expect(Array.from(zip.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const raw = new TextDecoder().decode(zip);
    expect(raw).toContain('<t xml:space="preserve">Regular</t>');
    expect(raw).toContain('<t xml:space="preserve">regular@utexas.edu</t>');
    expect(raw).not.toContain('admin@utexas.edu'); // who=active

    const pdf = await exportAs(U.admin, '?who=active&cols=name,email&format=pdf');
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get('Content-Type')).toBe('application/pdf');
    expect(pdf.headers.get('Content-Disposition')).toMatch(/\.pdf"/);
    const body = Array.from(new Uint8Array(await pdf.arrayBuffer()), (b) =>
      String.fromCharCode(b),
    ).join('');
    expect(body.startsWith('%PDF-1.4')).toBe(true);
    expect(body).toContain('(Texas Robotics) Tj');
    expect(body).toContain('(regular@utexas.edu) Tj');
    expect(body).toMatch(/\(Roster export · Active members · 1 member · Exported/);

    // Logged like a CSV export; the log has no format column (0037).
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM org_export_log').get().n).toBe(2);
  });
});
