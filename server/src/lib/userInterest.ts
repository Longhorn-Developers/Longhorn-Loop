import { TAXONOMY_BUCKETS } from '../../../shared/taxonomy';
import type { UserInterest } from './scoring';

/**
 * Build a user's interest profile from user_tags + derived buckets. Shared by
 * the event feeds and org recommendations, so both read "interested in" the
 * same way.
 */
export async function loadUserInterest(
  db: D1Database,
  userId: number | null,
): Promise<UserInterest> {
  if (userId === null) return { tags: new Set(), bucketIds: new Set() };

  const tagRows = await db
    .prepare('SELECT tag FROM user_tags WHERE user_id = ?')
    .bind(userId)
    .all();
  const tags = new Set((tagRows.results as any[]).map((r) => r.tag as string));

  // Derive the buckets those tags belong to, from the shared taxonomy.
  const bucketIds = new Set<string>();
  for (const bucket of TAXONOMY_BUCKETS) {
    if (bucket.tags.some((t) => tags.has(t))) bucketIds.add(bucket.id);
  }
  return { tags, bucketIds };
}
