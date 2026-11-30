-- Migration 0022: one storage format for event datetimes (LOOP-296)
--
-- Rewrites events.start_datetime / end_datetime into the format
-- server/src/lib/eventDatetime.ts writes from now on: Date#toISOString(),
-- "YYYY-MM-DDTHH:MM:SS.sssZ". Fixed-width UTC, so TEXT order is time order.
-- Before this, prod held four formats side by side ("+00:00", "-05:00"/"-06:00",
-- ".000Z", and a bare "YYYY-MM-DD" for all-day events), which sorted wrong
-- and let started events through every `> datetime('now')` filter.
--
-- Data only; no schema change, so schema.sql is untouched.
--
-- Bare dates mean Chicago time, as in toStoredEventDatetime(): a start is
-- midnight that day, an end (or the missing end of an all-day event) is
-- 23:59:59 that day. SQLite has no time zones, so the Chicago offset is
-- derived from the US DST rule: CDT (UTC-5) from the second Sunday of March to
-- the first Sunday of November, 2 AM local both ways.
--   date(Y || '-03-08', 'weekday 0')  = second Sunday of March
--   date(Y || '-11-01', 'weekday 0')  = first Sunday of November
-- Midnight on the March switch day is still CST, and midnight on the November
-- one is still CDT, hence `>` / `<=` for starts and `>=` / `<` for 23:59:59.
-- test/test_event_datetime.ts runs this file against the same inputs as the
-- TypeScript and requires identical output, DST switch days included.
--
-- Order matters: the end of an all-day event is computed from its bare start
-- date, so ends are rewritten before starts.

-- 1. All-day events with no end: close of the start day.
UPDATE events
SET end_datetime =
  date(start_datetime, '+1 day') ||
  CASE
    WHEN start_datetime >= date(substr(start_datetime, 1, 4) || '-03-08', 'weekday 0')
     AND start_datetime <  date(substr(start_datetime, 1, 4) || '-11-01', 'weekday 0')
    THEN 'T04:59:59.000Z'
    ELSE 'T05:59:59.000Z'
  END
WHERE end_datetime IS NULL
  AND start_datetime GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]';

-- 2. Bare end dates (multi-day all-day events): close of that day.
UPDATE events
SET end_datetime =
  date(end_datetime, '+1 day') ||
  CASE
    WHEN end_datetime >= date(substr(end_datetime, 1, 4) || '-03-08', 'weekday 0')
     AND end_datetime <  date(substr(end_datetime, 1, 4) || '-11-01', 'weekday 0')
    THEN 'T04:59:59.000Z'
    ELSE 'T05:59:59.000Z'
  END
WHERE end_datetime GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]';

-- 3. Bare start dates: midnight that day.
UPDATE events
SET start_datetime =
  start_datetime ||
  CASE
    WHEN start_datetime >  date(substr(start_datetime, 1, 4) || '-03-08', 'weekday 0')
     AND start_datetime <= date(substr(start_datetime, 1, 4) || '-11-01', 'weekday 0')
    THEN 'T05:00:00.000Z'
    ELSE 'T06:00:00.000Z'
  END
WHERE start_datetime GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]';

-- 4. Everything carrying a zone ("Z" or "+HH:MM"/"-HH:MM"): SQLite applies the
-- offset itself and strftime renders UTC. Already-canonical rows come out
-- unchanged. Zoneless timestamps are left alone -- SQLite would read them as
-- UTC, ingest reads them as Chicago -- and get rewritten by the next scrape;
-- prod had none when this was written.
UPDATE events
SET start_datetime = strftime('%Y-%m-%dT%H:%M:%fZ', start_datetime)
WHERE start_datetime GLOB '*Z'
   OR start_datetime GLOB '*[+-][0-9][0-9]:[0-9][0-9]';

UPDATE events
SET end_datetime = strftime('%Y-%m-%dT%H:%M:%fZ', end_datetime)
WHERE end_datetime GLOB '*Z'
   OR end_datetime GLOB '*[+-][0-9][0-9]:[0-9][0-9]';

-- 5. An end before its start is unusable; ingest drops it the same way.
UPDATE events
SET end_datetime = NULL
WHERE end_datetime IS NOT NULL
  AND end_datetime < start_datetime;
