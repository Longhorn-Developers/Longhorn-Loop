// Poll posts (LOOP-385): the composer's poll builder and the post card's
// vote UI. Server: POST /orgs/:orgId/posts with type 'poll', POST
// /orgs/:orgId/posts/:postId/vote; rules in shared/orgPosts.ts.
//
// THE BUILDER keeps 2-6 option rows (MIN/MAX_POLL_OPTIONS): the remove
// control disappears at two and "+ Add option" at six, so the list can't be
// put in a state the server would refuse for its length. Duplicates and blank
// rows are still possible while typing; the composer shows
// pollOptionsProblem's reason and holds Post until it is fixed, the same
// function the Worker runs.
//
// THE CARD votes on tap: one tap on a single-choice poll is the vote, and on
// a multi-select poll each tap toggles that option and sends the whole set
// (the route replaces the vote, so there is no separate "Submit" step to
// forget). Before voting, the options are plain rows with no numbers -- the
// server sends none (votes: null) until the viewer has voted, or the poll has
// closed, so seeing the leader can't decide the vote. After, each row is a
// result bar with its percent, the viewer's pick marked.
//
// Signed-out viewers see the rows and "Sign in to vote", nothing tappable: the
// route is 401 for them anyway.

import IconButton from '@/app/components/buttons/IconButton';
import DateTimeField from '@/app/components/create-event/DateTimeField';
import {
  ConsoleBar,
  ConsoleCheckbox,
  ConsoleRadio,
  ConsoleToggle,
} from '@/app/components/org/console/ConsoleUi';
import { describeError } from '@/app/components/org/console/OrgOfficersSection';
import { scheduledWhen } from '@/app/components/org/console/OrgScheduledPosts';
import { ApiError, api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import ChipCloseIcon from '@/assets/images/chip-close.svg';
import {
  MAX_POLL_OPTION_LENGTH,
  MAX_POLL_OPTIONS,
  MIN_POLL_OPTIONS,
  type OrgPost,
} from '@/shared/orgPosts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

export function PollBuilder({
  options,
  onOptionsChange,
  multi,
  onMultiChange,
  closesAt,
  onClosesAtChange,
  opensAt,
}: {
  options: string[];
  onOptionsChange: (next: string[]) => void;
  multi: boolean;
  onMultiChange: (next: boolean) => void;
  closesAt: string | null;
  onClosesAtChange: (next: string | null) => void;
  /** When the poll goes live (the schedule time, else now): the close floor. */
  opensAt: string;
}) {
  const elevation = useElevation();
  const colors = useThemeColors();
  const setAt = (i: number, label: string) =>
    onOptionsChange(options.map((o, j) => (j === i ? label : o)));

  return (
    <View className="gap-[12px]">
      <Text className="font-roboto-medium text-[16px] leading-[19px] text-lhlSecondaryTextGrey">
        Options
      </Text>
      {options.map((option, i) => (
        <View
          key={i}
          className="h-[42px] flex-row items-center gap-[8px] rounded-[8px] border border-lhlBorderSoft bg-lhlSurface px-[12px]"
        >
          <TextInput
            value={option}
            onChangeText={(t) => setAt(i, t)}
            placeholder={`Option ${i + 1}`}
            placeholderTextColor={colors.inkSecondary}
            maxLength={MAX_POLL_OPTION_LENGTH}
            accessibilityLabel={`Option ${i + 1}`}
            className="font-roboto flex-1 p-0 text-[13px] text-lhlInk"
          />
          {options.length > MIN_POLL_OPTIONS ? (
            // 44 box, cross on the right edge where it was drawn (app/lib/sizing.ts);
            // the 10pt glyph with slop had no width to it at all.
            <IconButton
              accessibilityLabel={`Remove option ${i + 1}`}
              onPress={() => onOptionsChange(options.filter((_, j) => j !== i))}
              align="end"
              className="-my-[1px]"
            >
              <ChipCloseIcon width={10} height={10} color={colors.inkSecondary} />
            </IconButton>
          ) : null}
        </View>
      ))}
      {options.length < MAX_POLL_OPTIONS ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Add an option"
          onPress={() => onOptionsChange([...options, ''])}
          className="min-h-tap justify-center self-start"
        >
          <Text className="font-roboto-semibold text-control text-lhlAccent">+ Add option</Text>
        </Pressable>
      ) : null}

      <View
        className="min-h-[63px] flex-row items-center gap-[12px] rounded-[12px] border border-lhlBorderSoft bg-lhlSurface p-[12px]"
        style={elevation.card}
      >
        <View className="flex-1 gap-[2px]">
          <Text className="font-roboto-medium text-[16px] leading-[19px] text-lhlInk">
            Allow several choices
          </Text>
          <Text className="font-roboto text-[13px] leading-[16px] text-lhlSecondaryTextGrey">
            Voters can pick more than one option
          </Text>
        </View>
        <ConsoleToggle
          size="small"
          value={multi}
          onChange={onMultiChange}
          accessibilityLabel="Allow several choices"
        />
      </View>

      <View
        className="gap-[12px] rounded-[12px] border border-lhlBorderSoft bg-lhlSurface p-[12px]"
        style={elevation.card}
      >
        <View className="flex-row items-center gap-[12px]">
          <View className="flex-1 gap-[2px]">
            <Text className="font-roboto-medium text-[16px] leading-[19px] text-lhlInk">
              Close voting
            </Text>
            <Text className="font-roboto text-[13px] leading-[16px] text-lhlSecondaryTextGrey">
              {closesAt ? 'Votes stop at the time below' : 'Open until you delete the post'}
            </Text>
          </View>
          <ConsoleToggle
            size="small"
            value={closesAt !== null}
            // A day after it opens is a reasonable first guess to adjust.
            onChange={(on) =>
              onClosesAtChange(
                on ? new Date(new Date(opensAt).getTime() + 86_400_000).toISOString() : null,
              )
            }
            accessibilityLabel="Close voting at a set time"
          />
        </View>
        {closesAt ? (
          <DateTimeField
            label="Closes at"
            iso={closesAt}
            onChange={onClosesAtChange}
            minimumIso={opensAt}
          />
        ) : null}
      </View>
    </View>
  );
}

/** "12 votes · Closes Tomorrow · 6:00 PM", "Closed · 12 votes", "Vote to see results". */
function pollFooter(poll: NonNullable<OrgPost['poll']>, signedIn: boolean, now: Date): string {
  const parts: string[] = [];
  if (poll.closed) parts.push('Closed');
  if (poll.total_votes !== null) {
    parts.push(`${poll.total_votes} vote${poll.total_votes === 1 ? '' : 's'}`);
  } else if (!poll.closed) {
    parts.push(signedIn ? 'Vote to see results' : 'Sign in to vote');
  }
  if (!poll.closed && poll.closes_at) parts.push(`Closes ${scheduledWhen(poll.closes_at, now)}`);
  if (poll.multi && !poll.closed) parts.push('Pick any');
  return parts.join(' · ');
}

export function PollCard({
  post,
  orgId,
  token,
}: {
  post: OrgPost;
  orgId: number;
  token: string | null;
}) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => new Date());
  const poll = post.poll;

  const vote = useMutation({
    mutationFn: (optionIds: number[]) =>
      api.post<{ post: OrgPost }>(`/orgs/${orgId}/posts/${post.id}/vote`, {
        token,
        body: { option_ids: optionIds },
      }),
    onMutate: () => setError(null),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: orgKeys.posts(orgId) }),
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) {
        setError('Voting has closed.');
        queryClient.invalidateQueries({ queryKey: orgKeys.posts(orgId) });
      } else setError(describeError(err, 'Couldn’t save your vote. Try again.'));
    },
  });

  if (!poll) return null;
  const signedIn = !!token;
  const canVote = signedIn && !poll.closed && post.status !== 'scheduled';
  const mine = new Set(poll.my_vote ?? []);

  const press = (id: number) => {
    if (!canVote || vote.isPending) return;
    if (!poll.multi) {
      if (!mine.has(id)) vote.mutate([id]);
      return;
    }
    const next = new Set(mine);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    vote.mutate([...next]);
  };

  return (
    <View className={`gap-[8px] ${vote.isPending ? 'opacity-60' : ''}`}>
      <View accessibilityRole={poll.multi ? undefined : 'radiogroup'} className="gap-[8px]">
        {poll.options.map((option) => {
          const picked = mine.has(option.id);
          const label = poll.results_visible
            ? `${option.label}, ${option.share ?? 0} percent${picked ? ', your vote' : ''}`
            : option.label;
          return (
            <Pressable
              key={option.id}
              accessibilityRole={poll.multi ? 'checkbox' : 'radio'}
              accessibilityLabel={label}
              accessibilityState={{ checked: picked, disabled: !canVote }}
              disabled={!canVote || vote.isPending}
              onPress={() => press(option.id)}
              // min-h-row: a tappable list row is 48 at least (app/lib/sizing.ts).
              className={`min-h-row justify-center gap-[6px] rounded-[8px] border px-[12px] py-[10px] ${
                picked
                  ? 'border-lhlBurntOrange bg-lhlBrandTint'
                  : 'border-lhlBorderSoft bg-lhlSurface'
              }`}
            >
              <View className="flex-row items-center gap-[8px]">
                {canVote ? (
                  poll.multi ? (
                    <ConsoleCheckbox checked={picked} />
                  ) : (
                    <ConsoleRadio selected={picked} />
                  )
                ) : null}
                <Text
                  numberOfLines={2}
                  className={`flex-1 text-[14px] text-lhlInk ${
                    picked ? 'font-roboto-semibold' : 'font-roboto'
                  }`}
                >
                  {option.label}
                </Text>
                {poll.results_visible ? (
                  <Text className="font-roboto-semibold text-[13px] text-lhlInk">
                    {option.share ?? 0}%
                  </Text>
                ) : null}
              </View>
              {poll.results_visible ? (
                <View className="flex-row">
                  <ConsoleBar ratio={(option.share ?? 0) / 100} />
                </View>
              ) : null}
            </Pressable>
          );
        })}
      </View>
      <Text className="font-roboto text-[12px] text-lhlSecondaryTextGrey">
        {pollFooter(poll, signedIn, now)}
      </Text>
      {error ? (
        <Text className="font-roboto text-[12px] text-lhlDestructiveRed">{error}</Text>
      ) : null}
    </View>
  );
}
