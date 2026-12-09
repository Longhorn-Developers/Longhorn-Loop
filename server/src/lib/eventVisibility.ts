// Draft visibility (LOOP-360).
//
// A draft is an event row an org team is still writing. It must never reach a
// public surface: not a feed, not a profile grid, not a saved list, not a
// notification. Most public paths were already safe because they filter on
// `e.status = 'active'` (feeds, GET /events, the reminder cron, the headcount
// summary). The rest filter only on is_archived / dates -- the profile and
// org-profile grids, Past Events, Saved -- and those take this fragment.
//
// COALESCE because events.status is nullable in schema.sql (DEFAULT 'active'
// with no NOT NULL), and `NULL <> 'draft'` is NULL, which would hide a row
// rather than show it.
//
// SQL assumes the events table is aliased `e`, like the conditions in
// users.worker.ts.

export const NOT_DRAFT_CONDITION = `COALESCE(e.status, 'active') <> 'draft'`;

/**
 * An undated draft stores '' in the NOT NULL start_datetime column (see
 * migration 0028). The API reports that as null so no client ever calls
 * `new Date('')` on it.
 */
export function presentEventDates<T extends Record<string, unknown>>(row: T): T {
  if (row.start_datetime === '') return { ...row, start_datetime: null };
  return row;
}
