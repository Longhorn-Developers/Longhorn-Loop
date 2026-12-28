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
export type ModerationResult = {
  state: ModerationState;
  reason: string | null;
  /** Whether the author can still ask for another look at this decision. */
  can_appeal?: boolean;
};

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
    const why =
      result.reason === 'reported'
        ? 'Several people reported it.'
        : 'Our automatic check wasn’t sure about it. You can edit it to try again.';
    // Feeds only carry events. For the rest, what limiting costs is the
    // notification.
    return noun === 'event'
      ? {
          title: 'Your event is live, but not in feeds',
          body: `Anyone with the link can see it, but we’re not recommending it for now. ${why}`,
        }
      : {
          title: `Your ${noun} is live, but nobody was notified`,
          body: why,
        };
  }
  return {
    // True whether it never went out or was taken down later.
    title: `Your ${noun} isn’t public`,
    body: `${moderationReasonText(result.reason)} Only you can see it. You can edit it to try again.`,
  };
}

export const MAX_APPEAL_LENGTH = 500;

/** The rules a moderator can pick when removing something. */
export const MODERATION_RULES: { code: string; label: string }[] = [
  { code: 'violence', label: 'Violence' },
  { code: 'hate', label: 'Hate' },
  { code: 'sexual', label: 'Sexual' },
  { code: 'harassment', label: 'Harassment' },
  { code: 'scam', label: 'Scam' },
  { code: 'fake_or_troll', label: 'Fake or troll' },
  { code: 'self_harm', label: 'Self-harm' },
  { code: 'other', label: 'Other' },
];

/** Suspended until a moderator says otherwise. */
export const SUSPENDED_UNTIL_REVIEWED = '9999-12-31 00:00:00';

/** `until` is the stored UTC value, 'YYYY-MM-DD HH:MM:SS'. */
export function suspensionText(until: string, reason: string | null): string {
  const length =
    until === SUSPENDED_UNTIL_REVIEWED
      ? 'until a moderator reviews your account'
      : `until ${new Intl.DateTimeFormat('en-US', {
          timeZone: 'America/Chicago',
          dateStyle: 'long',
          timeStyle: 'short',
        }).format(new Date(`${until.replace(' ', 'T')}Z`))}`;
  return (
    `You can’t post ${length}.${reason ? ` Reason: ${reason.replace(/[.\s]+$/, '')}.` : ''} ` +
    'You can still browse and RSVP, and ask for a review in Settings.'
  );
}
