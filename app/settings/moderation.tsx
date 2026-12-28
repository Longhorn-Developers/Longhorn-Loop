// The moderation screen (LOOP-402), for people in the `moderators` table. The
// server checks that on every request; hiding the row in Settings is only
// tidiness.
//
// Two things here wait for a person: accounts (nothing else suspends anyone) and
// reports the AI can't judge, such as one about a photo. The rest has already
// been handled and is for fixing mistakes.
//
// ?type=event&id=5 also shows that one post, held back or not. The event page
// links here with it, for a bad post the AI missed.

import {
  ConsoleButton,
  ConsoleChip,
  ConsoleScreenHeader,
  Pill,
} from '@/app/components/org/console/ConsoleUi';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { api } from '@/app/lib/api';
import { useOpenInTabs } from '@/app/lib/openInTabs';
import { useElevation } from '@/app/lib/elevation';
import { moderation as moderationKeys, events, feed, user } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import {
  MODERATION_RULES,
  moderationReasonText,
  suspensionText,
  type ModerationState,
} from '@/shared/moderation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import React, { useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

type Item = {
  type: string;
  id: number;
  title: string;
  body: string | null;
  author: string | null;
  org: string | null;
  page: string;
  state: ModerationState;
  section: 'reports' | 'appeal' | 'hidden' | 'limited' | 'rejected' | 'none';
  reason: string | null;
  ai: string[];
  reports: { reasons: string[]; description: string }[];
  appeal: { explanation: string | null; outcome: string | null } | null;
};
type Account = {
  user_id: number;
  name: string;
  flag: 'strikes' | 'threat' | null;
  strikes: { title: string; reason: string | null; appeal: string | null }[];
  suspended_until: string | null;
  review_note: string | null;
};
type Action = {
  id: number;
  moderator: string | null;
  action: string;
  type: string;
  content_id: number;
  reason: string;
  undone: boolean;
  can_undo: boolean;
};
type Queue = { accounts: Account[]; items: Item[]; actions: Action[] };

const SECTIONS: { key: Item['section']; title: string }[] = [
  { key: 'reports', title: 'Reports waiting for a person' },
  { key: 'appeal', title: 'Appeals turned down' },
  { key: 'hidden', title: 'Hidden after reports' },
  { key: 'limited', title: 'Limited' },
  { key: 'rejected', title: 'Rejected' },
];

const LENGTHS: { label: string; days: number | null }[] = [
  { label: '1 day', days: 1 },
  { label: '7 days', days: 7 },
  { label: 'Until reviewed', days: null },
];

/** What a button is about to do, while its reason is being typed. */
type Draft = { key: string; label: string; path: string; asks?: 'rule' | 'length' };

const Heading = ({ children }: { children: string }) => (
  <Text accessibilityRole="header" className="font-roboto-semibold text-[16px] text-lhlInk">
    {children}
  </Text>
);
const Line = ({ children }: { children: React.ReactNode }) => (
  <Text className="font-roboto text-[14px] leading-[20px] text-lhlSecondaryTextGrey">
    {children}
  </Text>
);

function Card({ children }: { children: React.ReactNode }) {
  const elevation = useElevation();
  return (
    <View
      className="gap-[8px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface p-[12px]"
      style={elevation.card}
    >
      {children}
    </View>
  );
}

export default function ModerationScreen() {
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  const openInTabs = useOpenInTabs();
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;
  const params = useLocalSearchParams<{ type?: string; id?: string }>();
  const [draft, setDraft] = useState<Draft | null>(null);

  const queue = useQuery({
    queryKey: moderationKeys.queue(),
    queryFn: () => api.get<Queue>('/moderation/queue', { token }),
    enabled: !!token,
  });
  const single = useQuery({
    queryKey: moderationKeys.item(params.type ?? '', params.id ?? ''),
    queryFn: () =>
      api.get<{ item: Item }>(`/moderation/content/${params.type}/${params.id}`, { token }),
    enabled: !!token && !!params.type && !!params.id,
  });

  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body: object }) => api.post(path, { token, body }),
    onSuccess: () => {
      setDraft(null);
      queryClient.invalidateQueries({ queryKey: moderationKeys.all });
      queryClient.invalidateQueries({ queryKey: events.all });
      queryClient.invalidateQueries({ queryKey: feed.all });
      queryClient.invalidateQueries({ queryKey: user.all });
    },
  });

  const start = (next: Draft) => {
    act.reset();
    setDraft(next);
  };
  const form = (key: string) =>
    draft?.key === key ? (
      <ReasonForm
        key={draft.path}
        draft={draft}
        pending={act.isPending}
        failed={act.isError}
        onCancel={() => setDraft(null)}
        onSubmit={(body) => act.mutate({ path: draft.path, body })}
      />
    ) : null;

  const itemCard = (item: Item) => {
    const key = `${item.type}:${item.id}`;
    const base = `/moderation/content/${item.type}/${item.id}`;
    const isProfile = item.type === 'profile';
    const approve = item.state === 'visible' ? 'Keep' : 'Approve';
    // All that "remove" can take from a person. Anything more is a suspension.
    const remove = isProfile ? 'Hide bio' : 'Remove';
    return (
      <Card key={key}>
        <Text className="font-roboto-semibold text-[16px] text-lhlInk">{item.title}</Text>
        {item.body ? <Line>{item.body}</Line> : null}
        <Line>
          {[item.author ?? 'No author', item.org, item.state].filter(Boolean).join(' · ')}
        </Line>
        {item.reason ? <Line>{moderationReasonText(item.reason)}</Line> : null}
        {item.ai.length > 0 ? <Line>{item.ai.join('\n')}</Line> : null}
        {item.appeal ? (
          <Line>
            Appeal {item.appeal.outcome ?? 'waiting'}
            {item.appeal.explanation ? `: “${item.appeal.explanation}”` : ''}
          </Line>
        ) : null}
        {item.reports.map((r, i) => (
          <Line key={i}>
            Report ({r.reasons.join(', ')}): “{r.description}”
          </Line>
        ))}
        {form(key) ?? (
          <View className="flex-row flex-wrap gap-[8px]">
            <ConsoleButton label="View" onPress={() => openInTabs(item.page)} />
            {item.state !== 'visible' || item.section === 'reports' ? (
              <ConsoleButton
                label={approve}
                variant="primary"
                onPress={() => start({ key, label: approve, path: `${base}/approve` })}
              />
            ) : null}
            {isProfile && !item.body ? null : (
              <ConsoleButton
                label={remove}
                variant="destructive"
                onPress={() => start({ key, label: remove, path: `${base}/remove`, asks: 'rule' })}
              />
            )}
            {isProfile ? (
              <ConsoleButton
                label="Suspend"
                variant="destructive"
                onPress={() =>
                  start({
                    key,
                    label: 'Suspend',
                    path: `/moderation/users/${item.id}/suspend`,
                    asks: 'length',
                  })
                }
              />
            ) : null}
            {item.reports.length > 0 ? (
              <ConsoleButton
                label="Dismiss reports"
                onPress={() =>
                  start({ key, label: 'Dismiss reports', path: `${base}/dismiss-reports` })
                }
              />
            ) : null}
          </View>
        )}
      </Card>
    );
  };

  const accountCard = (a: Account) => {
    const key = `account:${a.user_id}`;
    const base = `/moderation/users/${a.user_id}`;
    return (
      <Card key={key}>
        <View className="flex-row items-center justify-between gap-[8px]">
          <Text className="shrink font-roboto-semibold text-[16px] text-lhlInk">{a.name}</Text>
          {a.flag ? (
            <Pill label={a.flag === 'threat' ? 'Threat' : 'Repeated'} tone="danger" semibold />
          ) : null}
        </View>
        {a.suspended_until ? (
          <Line>Suspended. They see: {suspensionText(a.suspended_until, null)}</Line>
        ) : null}
        {a.review_note ? <Line>Asked for a review: “{a.review_note}”</Line> : null}
        {a.strikes.map((s, i) => (
          <Line key={i}>
            {s.title}: {moderationReasonText(s.reason)}
            {s.appeal ? ` Appeal ${s.appeal}` : ''}
          </Line>
        ))}
        {form(key) ?? (
          <View className="flex-row flex-wrap gap-[8px]">
            <ConsoleButton
              label={a.suspended_until ? 'Change length' : 'Suspend'}
              variant="destructive"
              onPress={() =>
                start({ key, label: 'Suspend', path: `${base}/suspend`, asks: 'length' })
              }
            />
            {a.suspended_until ? (
              <ConsoleButton
                label="Lift suspension"
                onPress={() => start({ key, label: 'Lift suspension', path: `${base}/lift` })}
              />
            ) : null}
            {a.flag ? (
              <ConsoleButton
                label="Dismiss"
                onPress={() => start({ key, label: 'Dismiss', path: `${base}/dismiss-flag` })}
              />
            ) : null}
          </View>
        )}
      </Card>
    );
  };

  const data = queue.data;
  const nothing = !!data && data.accounts.length === 0 && data.items.length === 0;

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
      <KeyboardAvoidingView
        className="flex-1"
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 60, gap: 12 }}
          keyboardShouldPersistTaps="handled"
        >
          <ConsoleScreenHeader title="Moderation" />

          {single.data ? (
            <>
              <Heading>This post</Heading>
              {itemCard(single.data.item)}
            </>
          ) : null}

          {queue.isLoading ? <ActivityIndicator color={colors.brand} /> : null}
          {queue.isError ? (
            <>
              <Line>Couldn’t load this.</Line>
              <ConsoleButton label="Try again" grow={false} onPress={() => queue.refetch()} />
            </>
          ) : null}
          {nothing ? <Line>Nothing needs a look.</Line> : null}

          {data && data.accounts.length > 0 ? (
            <>
              <Heading>Accounts waiting for a decision</Heading>
              {data.accounts.map(accountCard)}
            </>
          ) : null}

          {SECTIONS.map(({ key, title }) => {
            const items = data?.items.filter((i) => i.section === key) ?? [];
            if (items.length === 0) return null;
            return (
              <React.Fragment key={key}>
                <Heading>{title}</Heading>
                {items.map(itemCard)}
              </React.Fragment>
            );
          })}

          {data && data.actions.length > 0 ? (
            <>
              <Heading>Recent actions</Heading>
              {data.actions.map((a) => (
                <Card key={a.id}>
                  <Line>
                    {a.moderator ?? 'Former moderator'}: {a.action} {a.type} {a.content_id}
                    {a.undone ? ' (undone)' : ''}
                    {'\n'}
                    {a.reason}
                  </Line>
                  {a.can_undo ? (
                    <ConsoleButton
                      label="Undo"
                      grow={false}
                      disabled={act.isPending}
                      onPress={() =>
                        act.mutate({ path: `/moderation/actions/${a.id}/undo`, body: {} })
                      }
                    />
                  ) : null}
                </Card>
              ))}
            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/** Every action needs a reason. Suspending and removing need one more choice. */
function ReasonForm({
  draft,
  pending,
  failed,
  onCancel,
  onSubmit,
}: {
  draft: Draft;
  pending: boolean;
  failed: boolean;
  onCancel: () => void;
  onSubmit: (body: object) => void;
}) {
  const colors = useThemeColors();
  const [reason, setReason] = useState('');
  const [rule, setRule] = useState('other');
  const [days, setDays] = useState<number | null>(1);
  const extra = draft.asks === 'rule' ? { rule } : draft.asks === 'length' ? { days } : {};

  return (
    <View className="gap-[8px]">
      {draft.asks === 'rule' ? (
        <View className="flex-row flex-wrap gap-[8px]">
          {MODERATION_RULES.map((r) => (
            <ConsoleChip
              key={r.code}
              label={r.label}
              accessibilityRole="radio"
              selected={rule === r.code}
              onPress={() => setRule(r.code)}
            />
          ))}
        </View>
      ) : null}
      {draft.asks === 'length' ? (
        <View className="flex-row flex-wrap gap-[8px]">
          {LENGTHS.map((l) => (
            <ConsoleChip
              key={l.label}
              label={l.label}
              accessibilityRole="radio"
              selected={days === l.days}
              onPress={() => setDays(l.days)}
            />
          ))}
        </View>
      ) : null}
      <TextInput
        accessibilityLabel="Reason"
        value={reason}
        onChangeText={setReason}
        // Only a suspension's reason is shown to the person it is about.
        placeholder={
          draft.asks === 'length' ? 'Reason (they will see this)' : 'Reason (for the log)'
        }
        placeholderTextColor={colors.inkSecondary}
        maxLength={300}
        multiline
        className="min-h-[64px] rounded-[8px] border border-lhlMutedBorder p-[10px] font-roboto text-[14px] text-lhlInk"
        style={{ textAlignVertical: 'top' }}
      />
      {failed ? (
        <Text className="font-roboto text-[12px] text-lhlDestructiveRed">
          That didn’t work. Try again.
        </Text>
      ) : null}
      <View className="flex-row gap-[8px]">
        <ConsoleButton label="Cancel" disabled={pending} onPress={onCancel} />
        <ConsoleButton
          label={draft.label}
          variant={draft.asks ? 'destructive' : 'primary'}
          disabled={pending || !reason.trim()}
          onPress={() => onSubmit({ reason: reason.trim(), ...extra })}
        />
      </View>
    </View>
  );
}
