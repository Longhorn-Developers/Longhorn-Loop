// Telling someone their post was held back (LOOP-402). One place, so posting an
// event, editing one, an org update and an announcement all say it the same way.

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
