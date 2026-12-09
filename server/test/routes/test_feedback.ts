/**
 * Post-event feedback forms (LOOP-368), through the real Worker app against
 * SQLite built from schema.sql (harness.ts).
 *
 * Pins: the form, send and results are the host org's team only; answering is
 * checked-in attendees only, once, and only after the form went out; a form is
 * sent once whichever of cron / "Send now" gets there first; the cron sends
 * only saved, auto, due forms; and -- the one that matters most -- nothing a
 * team member can read carries a respondent's user id.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_FEEDBACK_QUESTIONS } from '../../../shared/eventFeedback';
import { sendDueFeedbackForms } from '../../src/lib/eventFeedback';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const ORG = 700;
const OTHER_ORG = 701;
const ENDED = 20; // ended 3h ago: default 2h delay is due
const JUST_ENDED = 21; // ended 30 min ago: not due yet
const FUTURE = 22;
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
  rival: { id: 3, email: 'rival@utexas.edu' },
  came1: { id: 4, email: 'came1@utexas.edu' },
  came2: { id: 5, email: 'came2@utexas.edu' },
  rsvpOnly: { id: 6, email: 'rsvp@utexas.edu' },
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

/** Every numeric field anywhere in a JSON value that could be a user id. */
function containsUserId(value: unknown, ids: number[]): boolean {
  const text = JSON.stringify(value);
  return /"user_id"|"userId"|"user"/.test(text) || ids.some((id) => text.includes(`"id":${id},`));
}

describeOrSkip('feedback forms (LOOP-368)', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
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
    const insert = h.db.prepare(
      `INSERT INTO events (id, source, source_event_id, title, start_datetime, end_datetime,
                           host_organization_id)
       VALUES (?, 'user_created', ?, ?, ?, ?, ?)`,
    );
    insert.run(ENDED, 'e20', 'GM', hoursFromNow(-5), hoursFromNow(-3), ORG);
    insert.run(JUST_ENDED, 'e21', 'Social', hoursFromNow(-2), hoursFromNow(-0.5), ORG);
    insert.run(FUTURE, 'e22', 'Later', hoursFromNow(24), hoursFromNow(26), ORG);
    h.db
      .prepare(
        `INSERT INTO event_attendance (event_id, user_id, method) VALUES
           (?, ?, 'qr'), (?, ?, 'qr'), (?, ?, 'qr')`,
      )
      .run(ENDED, U.came1.id, ENDED, U.came2.id, JUST_ENDED, U.came1.id);
    h.db
      .prepare(`INSERT INTO event_rsvps (user_id, event_id, status) VALUES (?, ?, 'going')`)
      .run(U.rsvpOnly.id, ENDED);
  });

  const notifications = (type = 'event_feedback_request') =>
    h.db
      .prepare('SELECT user_id, event_id FROM notifications WHERE type = ? ORDER BY user_id')
      .all(type);

  it('shows the default questions to the team before anything is saved', async () => {
    const res = await h.json(U.editor.email, 'GET', `/events/${ENDED}/feedback-form`);
    expect(res.status).toBe(200);
    expect(res.body.form.saved).toBe(false);
    expect(res.body.form.questions).toEqual(DEFAULT_FEEDBACK_QUESTIONS);
    expect(res.body.form.send_after_minutes).toBe(120);

    for (const who of [U.rival, U.came1]) {
      expect((await h.json(who.email, 'GET', `/events/${ENDED}/feedback-form`)).status).toBe(403);
    }
    expect((await h.json(null, 'GET', `/events/${ENDED}/feedback-form`)).status).toBe(401);
  });

  it('saves questions, gives new ones ids, and refuses a type change', async () => {
    const put = await h.json(U.admin.email, 'PUT', `/events/${ENDED}/feedback-form`, {
      questions: [
        { id: 'overall', type: 'rating', label: 'Rate it', enabled: true },
        { type: 'text', label: 'Anything else?' },
      ],
      send_after_minutes: 60,
      auto_send: false,
    });
    expect(put.status).toBe(200);
    expect(put.body.form.saved).toBe(true);
    expect(put.body.form.auto_send).toBe(false);
    expect(put.body.form.questions[1].id).toMatch(/^q_/);

    const bad = await h.json(U.admin.email, 'PUT', `/events/${ENDED}/feedback-form`, {
      questions: [{ id: 'overall', type: 'text', label: 'Rate it' }],
    });
    expect(bad.status).toBe(400);
    expect(bad.body.fields.questions).toMatch(/change type/);

    const rival = await h.json(U.rival.email, 'PUT', `/events/${ENDED}/feedback-form`, {
      auto_send: true,
    });
    expect(rival.status).toBe(403);
  });

  it('sends manually once, to everyone checked in and nobody else', async () => {
    const first = await h.json(U.editor.email, 'POST', `/events/${ENDED}/feedback/send`);
    expect(first.status).toBe(200);
    expect(first.body.recipients).toBe(2);
    expect(notifications()).toEqual([
      { user_id: U.came1.id, event_id: ENDED },
      { user_id: U.came2.id, event_id: ENDED },
    ]);

    const again = await h.json(U.editor.email, 'POST', `/events/${ENDED}/feedback/send`);
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('ALREADY_SENT');
    expect(notifications()).toHaveLength(2);

    // The cron sees it as sent too.
    await sendDueFeedbackForms(h.env.DB);
    expect(notifications()).toHaveLength(2);

    expect(
      (await h.json(U.admin.email, 'POST', `/events/${FUTURE}/feedback/send`)).body.error,
    ).toBe('EVENT_NOT_STARTED');
  });

  it('cron sends only saved, auto-send forms that are due', async () => {
    // Unsaved form on a due event: never auto-sent.
    expect(await sendDueFeedbackForms(h.env.DB)).toEqual({ forms: 0, notifications: 0 });

    await h.json(U.admin.email, 'PUT', `/events/${ENDED}/feedback-form`, { auto_send: true });
    await h.json(U.admin.email, 'PUT', `/events/${JUST_ENDED}/feedback-form`, { auto_send: true });
    const r = await sendDueFeedbackForms(h.env.DB);
    expect(r).toEqual({ forms: 1, notifications: 2 });
    expect(notifications().every((n: { event_id: number }) => n.event_id === ENDED)).toBe(true);

    // Second tick: nothing new.
    expect(await sendDueFeedbackForms(h.env.DB)).toEqual({ forms: 0, notifications: 0 });

    // Auto off: not sent even when due.
    h.db.prepare('UPDATE event_feedback_forms SET auto_send = 0, send_after_minutes = 0').run();
    h.db
      .prepare('UPDATE event_feedback_forms SET sent_at = NULL WHERE event_id = ?')
      .run(JUST_ENDED);
    expect((await sendDueFeedbackForms(h.env.DB)).forms).toBe(0);
  });

  it('lets attendees answer once, after the form is sent, and nobody else', async () => {
    const before = await h.json(U.came1.email, 'GET', `/events/${ENDED}/feedback`);
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({ available: false, answered: false, questions: [] });
    const early = await h.json(U.came1.email, 'POST', `/events/${ENDED}/feedback`, {
      answers: { overall: 5 },
    });
    expect(early.body.error).toBe('FEEDBACK_NOT_OPEN');

    await h.json(U.admin.email, 'POST', `/events/${ENDED}/feedback/send`);

    const open = await h.json(U.came1.email, 'GET', `/events/${ENDED}/feedback`);
    expect(open.body.available).toBe(true);
    expect(open.body.questions.map((q: { id: string }) => q.id)).toEqual([
      'overall',
      'enjoyed',
      'come_again',
      'suggestions',
    ]);

    // An RSVP who never checked in, and the org's own admin, are not attendees.
    for (const who of [U.rsvpOnly, U.admin]) {
      const res = await h.json(who.email, 'POST', `/events/${ENDED}/feedback`, {
        answers: { overall: 1 },
      });
      expect(res.status).toBe(403);
    }

    const bad = await h.json(U.came1.email, 'POST', `/events/${ENDED}/feedback`, {
      answers: { overall: 9 },
    });
    expect(bad.status).toBe(400);
    expect(
      (await h.json(U.came1.email, 'POST', `/events/${ENDED}/feedback`, { answers: { nope: 1 } }))
        .status,
    ).toBe(400);

    const ok = await h.json(U.came1.email, 'POST', `/events/${ENDED}/feedback`, {
      answers: { overall: 4, enjoyed: 'The pizza', come_again: true },
    });
    expect(ok.status).toBe(201);
    const dup = await h.json(U.came1.email, 'POST', `/events/${ENDED}/feedback`, {
      answers: { overall: 1 },
    });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toBe('ALREADY_ANSWERED');
    expect((await h.json(U.came1.email, 'GET', `/events/${ENDED}/feedback`)).body.answered).toBe(
      true,
    );
  });

  it('aggregates results for the team without exposing who answered', async () => {
    await h.json(U.admin.email, 'POST', `/events/${ENDED}/feedback/send`);
    await h.json(U.came1.email, 'POST', `/events/${ENDED}/feedback`, {
      answers: { overall: 4, enjoyed: 'The pizza', come_again: true },
    });
    await h.json(U.came2.email, 'POST', `/events/${ENDED}/feedback`, {
      answers: { overall: 2, suggestions: 'Bigger room', come_again: false },
    });

    const res = await h.json(U.editor.email, 'GET', `/events/${ENDED}/feedback/results`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      response_count: 2,
      recipient_count: 2,
      response_rate: 100,
      average_rating: 3,
      distribution: { '1': 0, '2': 1, '3': 0, '4': 1, '5': 0 },
    });
    const byId = Object.fromEntries(
      res.body.questions.map((q: { id: string }) => [q.id, q] as const),
    );
    expect(byId.come_again).toMatchObject({ yes: 1, no: 1 });
    expect(byId.enjoyed.answers).toEqual(['The pizza']);
    expect(byId.suggestions.answers).toEqual(['Bigger room']);
    // LOOP-368: each text answer carries its own response's headline rating.
    expect(res.body.quotes).toHaveLength(2);
    expect(res.body.quotes).toEqual(
      expect.arrayContaining([
        { question_id: 'enjoyed', text: 'The pizza', rating: 4 },
        { question_id: 'suggestions', text: 'Bigger room', rating: 2 },
      ]),
    );

    // Anonymity: no user ids, no user objects, no timestamps per answer.
    expect(containsUserId(res.body, [U.came1.id, U.came2.id])).toBe(false);
    expect(JSON.stringify(res.body)).not.toMatch(/created_at|came1|came2/);
    const form = await h.json(U.editor.email, 'GET', `/events/${ENDED}/feedback-form`);
    expect(containsUserId(form.body, [U.came1.id, U.came2.id])).toBe(false);

    expect((await h.json(U.came1.email, 'GET', `/events/${ENDED}/feedback/results`)).status).toBe(
      403,
    );
    expect((await h.json(U.rival.email, 'GET', `/events/${ENDED}/feedback/results`)).status).toBe(
      403,
    );
  });
});
