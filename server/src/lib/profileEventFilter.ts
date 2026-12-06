import {
  bucketsForFilter,
  eventTypesForFilter,
  type ProfileEventFilter,
} from '../../../shared/profileEventFilters';

/**
 * `AND (...)` for the General / Academic / Social chips on the profile's My
 * Events section and the org console's Events tab (LOOP-274).
 *
 * Both routes built this clause inline until LOOP-274, as identical copies.
 * It now has two branches, which is exactly the kind of thing two copies get
 * subtly different, so it lives here and both call it.
 *
 * The creator's event_type wins when it is set; the classifier's tags are only
 * consulted for rows without one:
 *
 *   (event_type IS NOT NULL AND event_type IN (types))
 *   OR (event_type IS NULL AND EXISTS (tag in buckets))
 *
 * The `IS NULL` guard on the second branch is the point. Without it, a
 * workshop whose description tripped the classifier's social keywords would
 * show under Social as well as Academic -- the tags would override the very
 * answer the creator gave. With it, a typed event is filed by its type alone.
 *
 * Bind count is |types| + |buckets|, at most 8 + 12 today, so D1's 100-param
 * limit is not a concern; the caller's other binds are a handful more.
 *
 * Returns empty SQL and no binds for `all`, matching blockedAuthorFilter, so
 * callers can splice it in unconditionally.
 */
export function profileEventFilterClause(
  filter: ProfileEventFilter,
  eventAlias = 'e',
): { sql: string; params: unknown[] } {
  const types = eventTypesForFilter(filter);
  const buckets = bucketsForFilter(filter);
  if (types.length === 0 && buckets.length === 0) return { sql: '', params: [] };

  const col = `${eventAlias}.event_type`;
  // `0` stands in for an empty IN list, which SQLite rejects as a syntax
  // error. Neither list is empty for any chip today, but a future chip with no
  // buckets should match nothing on that branch rather than 500.
  const typeMatch = types.length > 0 ? `${col} IN (${types.map(() => '?').join(', ')})` : '0';
  const tagMatch =
    buckets.length > 0
      ? `EXISTS (
           SELECT 1 FROM event_tags t
            WHERE t.event_id = ${eventAlias}.id
              AND t.bucket_id IN (${buckets.map(() => '?').join(', ')})
         )`
      : '0';

  return {
    sql: ` AND ((${col} IS NOT NULL AND ${typeMatch})
             OR (${col} IS NULL AND ${tagMatch}))`,
    params: [...types, ...buckets],
  };
}
