-- Migration 0050: a user's UT EPPN, the stable identity behind UT sign-in (LOOP-408)
--
-- users.ut_eppn -- eduPersonPrincipalName from UT's SAML assertion, e.g.
--   'abc123@utexas.edu', stored lowercase. Written only by loop-auth
--   (lib/utAccount.ts) when someone signs in with UT. NULL = never signed in
--   with UT (an emailed-code-only account, or a new account not yet linked).
--
-- WHY: sessions are keyed by email, and a student's UT email can change. The
-- EPPN cannot, so loop-auth finds the account by it first.
--
-- UNIQUE via an index, not the column: SQLite cannot ADD COLUMN ... UNIQUE.
-- A unique index still allows any number of NULLs.

ALTER TABLE users ADD COLUMN ut_eppn TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_ut_eppn ON users(ut_eppn);
