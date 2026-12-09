// "Message going" on the console's event cards (LOOP-361 / LOOP-365).
//
// There is no direct-message channel to attendees. What exists is the event
// announcement (POST /events/:id/announcements, built for Manage Event on the
// profile): a short update stored on the event and, with notify on, dropped
// into the notifications of everyone who RSVP'd or saved it. That is the
// closest real thing to "message the people going", so the button opens the
// same PostAnnouncementModal rather than a composer that sends nowhere.
//
// The audience is wider than the label: savers get it too, because the server
// picks the audience (getEventAudience), not this client. Narrowing it to
// Going only is a server change if the design insists on the literal reading.

import PostAnnouncementModal from '@/app/components/modals/PostAnnouncementModal';
import { ApiError, api } from '@/app/lib/api';
import { useMutation } from '@tanstack/react-query';
import React, { useState } from 'react';
import { Alert } from 'react-native';

export function useMessageGoing(token: string | null) {
  const [target, setTarget] = useState<{ id: number; title: string } | null>(null);

  const post = useMutation({
    mutationFn: ({ body, notify }: { body: string; notify: boolean }) => {
      if (!target) throw new Error('NO_EVENT');
      return api.post(`/events/${target.id}/announcements`, { token, body: { body, notify } });
    },
    onSuccess: () => setTarget(null),
    onError: (error) => {
      Alert.alert(
        'Could not send message',
        error instanceof ApiError && error.status === 403
          ? 'You do not have permission to message this event’s attendees.'
          : 'Something went wrong. Please try again.',
      );
    },
  });

  const modal = (
    <PostAnnouncementModal
      visible={target !== null}
      eventTitle={target?.title ?? ''}
      submitting={post.isPending}
      onCancel={() => setTarget(null)}
      onPost={(body, notify) => post.mutate({ body, notify })}
    />
  );

  return { open: (event: { id: number; title: string }) => setTarget(event), modal };
}
