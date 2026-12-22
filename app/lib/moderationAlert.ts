// Telling someone their post was held back (LOOP-402). One place, so posting an
// event, editing one, an org update and an announcement all say it the same way.

import { ApiError } from '@/app/lib/api';
import { moderationNotice, type ModerationResult } from '@/shared/moderation';
import { Alert } from 'react-native';

/** Present on a write's response only while moderation acts on its decisions. */
export type Moderated = { moderation?: ModerationResult | null };

/** Says nothing when the post simply went live, which is nearly always. */
export function alertIfHeldBack(
  response: Moderated | null | undefined,
  noun: 'event' | 'update' | 'announcement',
): void {
  const notice = moderationNotice(response?.moderation, noun);
  if (notice) Alert.alert(notice.title, notice.body);
}

/** Why and until when, if that is why the server refused a post. */
export function suspendedMessage(err: unknown): string | null {
  const body = err instanceof ApiError ? (err.body as Record<string, unknown> | null) : null;
  return body?.error === 'ACCOUNT_SUSPENDED' ? String(body.message) : null;
}
