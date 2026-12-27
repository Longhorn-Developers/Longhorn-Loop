// The columns every org list returns (GET /orgs/search, GET /orgs/recommended),
// kept in one place so the two can't count followers differently. The Orgs
// tab's "+142 this week" chip and the trending order both depend on that.

/**
 * SELECT columns for one org in a list. `alias` is the organizations table's
 * name in the query around it. No placeholders, so callers add their own binds
 * without having to account for any here.
 */
export function orgListColumnsSql(alias: string): string {
  return `${alias}.id, ${alias}.name, ${alias}.profile_picture, ${alias}.category, ${alias}.verified,
              ${alias}.verification_status, ${alias}.bio, ${alias}.created_at,
              (SELECT COUNT(*) FROM org_followers f
                WHERE f.org_id = ${alias}.id) AS follower_count,
              (SELECT COUNT(*) FROM org_members m
                WHERE m.org_id = ${alias}.id AND m.role = 'admin') AS admin_count,
              (SELECT COUNT(*) FROM org_followers f
                WHERE f.org_id = ${alias}.id AND f.created_at >= datetime('now', '-7 days')) AS trending_score`;
}
