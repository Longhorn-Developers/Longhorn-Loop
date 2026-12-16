-- Migration 0045: org dues tracking (LOOP-340)
--
-- Frame: My Orgs "NEEDS YOU" dues row (10463:39415). TRACKING ONLY: Loop does
-- not process payments (see shared/orgDues.ts). Officers set what is owed and
-- where to pay; members tap "Pay", which opens that link; an officer marks
-- them paid by hand. Routes: GET /orgs/mine/dues, GET|PUT|DELETE
-- /orgs/:orgId/dues, PUT|DELETE /orgs/:orgId/dues/payments/:userId
-- (routes/orgs.worker.ts).
--
-- org_dues -- at most one CURRENT dues period per org (UNIQUE org_id).
--   amount_cents  integer cents, 1..MAX_DUES_CENTS (shared/orgDues.ts).
--   label         what it covers, "Fall semester"; NULL = unsaid.
--   due_date      calendar date YYYY-MM-DD; NULL = no deadline.
--   payment_url   the org's own http(s) link (Venmo, a form, a site); NULL =
--                 they collect in person, and the member row has no Pay.
--   Editing the row (PUT) keeps its id, so fixing a typo in the amount keeps
--   everyone's paid marks. Ending the period is DELETE, which removes the row
--   and its payments; the next PUT starts a new id with nobody paid. That is
--   the "new semester, everyone owes again" reset, made explicit rather than
--   guessed from a changed label.
--
-- org_dues_payments -- one row per member an officer marked paid for that
--   period. No row = unpaid. marked_by is the officer (NULL once their
--   account is deleted; the mark stands).

CREATE TABLE IF NOT EXISTS org_dues (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id       INTEGER NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  label        TEXT,
  due_date     TEXT,
  payment_url  TEXT,
  updated_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS org_dues_payments (
  dues_id   INTEGER NOT NULL REFERENCES org_dues(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  marked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  marked_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (dues_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_org_dues_payments_user ON org_dues_payments(user_id);
