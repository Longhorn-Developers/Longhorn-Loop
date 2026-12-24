-- Hourly limits on sign-in code emails (src/lib/codeSendLimits.ts).
--
-- verification_codes keeps ONE row per email, so it can answer "when was the
-- last code sent" but not "how many went out this hour", for an address or for
-- the network asking. Each send writes up to two rows here: one for the
-- address and one for the requesting IP.
--
-- `key` is an HMAC of the address or IP, never the value itself, and rows are
-- deleted once they fall out of the one-hour window. Nothing here names a
-- person, so account deletion has nothing to clean up.
CREATE TABLE IF NOT EXISTS auth_code_sends (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  key     TEXT    NOT NULL,
  sent_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_code_sends_key ON auth_code_sends(key, sent_at);
CREATE INDEX IF NOT EXISTS idx_auth_code_sends_sent ON auth_code_sends(sent_at);
