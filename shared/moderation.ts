/**
 * What moderation tells people (LOOP-402), shared by the client and the Worker
 * so the screen after posting and the notification say the same thing.
 *
 * Dependency-free so both sides can import it.
 */

/**
 * Where a post stands. 'pending' only exists for the few seconds between saving
 * it and the checks finishing, and is treated like 'hidden' everywhere.
 *
 *   visible   feeds, search, notifications: everything
 *   limited   live for anyone with the link, on the org page and on the
 *             author's profile, but kept out of feeds and notifications
 *   hidden    the author and the org's officers only
 */
export type ModerationState = 'visible' | 'limited' | 'hidden' | 'pending';

/** Sent back with a post while moderation is acting on decisions. */
export type ModerationResult = { state: ModerationState; reason: string | null };

const REASON_TEXT: Record<string, string> = {
  violence: 'It looks like it threatens or encourages violence.',
  hate: 'It looks like it attacks people for who they are.',
  sexual: 'It looks like it contains sexual content.',
  harassment: 'It looks like it targets a specific person.',
  scam: 'It looks like it asks for personal or payment details.',
  fake_or_troll: 'It doesn’t look like a real event or update.',
  self_harm: 'It looks like it encourages self-harm.',
  other: 'It looks like it breaks our community guidelines.',
};

export function moderationReasonText(reason: string | null | undefined): string {
  return (reason && REASON_TEXT[reason]) || REASON_TEXT.other;
}

export type ModerationNotice = { title: string; body: string };

/** Null when there is nothing to tell the author: the post is simply live. */
export function moderationNotice(
  result: ModerationResult | null | undefined,
  noun: 'event' | 'update' | 'announcement' | 'bio' = 'event',
): ModerationNotice | null {
  if (!result || result.state === 'visible') return null;
  if (result.state === 'limited') {
    return {
      title: `Your ${noun} is live, but not in feeds`,
      body:
        result.reason === 'reported'
          ? 'Anyone with the link can see it. Several people reported it, so we’re not ' +
            'recommending it.'
          : 'Anyone with the link can see it. Our automatic check wasn’t sure about it, ' +
            'so we’re not recommending it for now. You can edit it to try again.',
    };
  }
  return {
    // True whether it never went out or was taken down later.
    title: `Your ${noun} isn’t public`,
    body: `${moderationReasonText(result.reason)} Only you can see it. You can edit it to try again.`,
  };
}
