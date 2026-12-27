// Which moderation states each kind of read may return (LOOP-402).
//
// SQL fragments, like eventVisibility.ts, so a query that forgets one is a
// query you can grep for. Over alias `e` for events and `p` for org posts.

/** Feeds, search and anything else that recommends an event to someone. */
export const EVENT_IN_FEEDS = `e.moderation_state = 'visible'`;

/** Anywhere a person already went looking: the org page, a profile, Saved. */
export const EVENT_NOT_HIDDEN = `e.moderation_state IN ('visible', 'limited')`;

export const POST_NOT_HIDDEN = `p.moderation_state IN ('visible', 'limited')`;

export function isHiddenState(state: unknown): boolean {
  return state === 'hidden' || state === 'pending';
}
