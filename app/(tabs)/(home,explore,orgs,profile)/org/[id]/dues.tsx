// Dues (LOOP-340): the console side of dues TRACKING, opened from People >
// Members' Dues row. GET / PUT / DELETE /orgs/:orgId/dues and PUT / DELETE
// /orgs/:orgId/dues/payments/:userId.
//
// Loop does not process payments (shared/orgDues.ts): there are no card
// fields here and never should be. The officer records the amount, what it
// covers, when it is due and the org's OWN payment link; members get a NEEDS
// YOU row on My Orgs whose Pay opens that link; officers mark them paid here.
//
// Calls that are not obvious from the markup:
//
// 1. WHO. Admins edit the dues (the form is read-only for editors, as the
//    join settings are); the whole team marks paid/unpaid. The server
//    enforces both; can_manage only decides what is drawn.
//
// 2. "END DUES PERIOD" is DELETE: it removes the dues AND every paid mark, so
//    the next Save starts a period with nobody paid. Editing and saving keeps
//    the marks -- fixing a typo in the amount must not un-pay forty people.
//    Hence the confirm step on End and not on Save.
//
// 3. The amount is typed in dollars and sent as integer cents
//    (parseDuesAmount); the due date is typed as YYYY-MM-DD. No Figma frame
//    covers this screen; it follows How people join's layout.

import { ConsoleButton, ConsoleToggle } from '@/app/components/org/console/ConsoleUi';
import { describeError } from '@/app/components/org/console/OrgOfficersSection';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { ApiError, api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import { checkExternalUrlInput } from '@/shared/externalUrl';
import { formatDuesAmount, isDuesDate, MAX_DUES_LABEL, parseDuesAmount } from '@/shared/orgDues';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

export interface OrgDues {
  id: number;
  amount_cents: number;
  label: string | null;
  due_date: string | null;
  payment_url: string | null;
}

export interface OrgDuesResponse {
  dues: OrgDues | null;
  members: {
    user: { id: number; first_name: string; last_name: string; email: string };
    paid: boolean;
    paid_at: string | null;
  }[];
  counts: { members: number; paid: number; unpaid: number };
  can_manage: boolean;
}

interface Draft {
  amount: string;
  label: string;
  dueDate: string;
  link: string;
}

function draftFrom(d: OrgDues | null): Draft {
  return {
    amount: d ? (d.amount_cents / 100).toFixed(d.amount_cents % 100 ? 2 : 0) : '',
    label: d?.label ?? '',
    dueDate: d?.due_date ?? '',
    link: d?.payment_url ?? '',
  };
}

function Field({
  label,
  value,
  onChangeText,
  placeholder,
  editable,
  error,
  helper,
  keyboardType = 'default',
  limit,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  placeholder: string;
  editable: boolean;
  error?: string;
  helper?: string;
  keyboardType?: 'default' | 'url' | 'decimal-pad';
  limit?: number;
}) {
  const colors = useThemeColors();
  return (
    <View className="gap-[8px]">
      <Text className="font-roboto-semibold text-[16px] text-lhlInk">{label}</Text>
      <View
        className={`rounded-[8px] border bg-lhlSurface p-[12px] ${
          error ? 'border-lhlDestructiveRed' : 'border-lhlPlaceholderGrey'
        }`}
      >
        <TextInput
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={colors.inkSecondary}
          editable={editable}
          maxLength={limit}
          keyboardType={keyboardType}
          autoCapitalize={keyboardType === 'default' ? 'sentences' : 'none'}
          autoCorrect={keyboardType === 'default'}
          accessibilityLabel={label}
          className="font-roboto p-0 text-[16px] text-lhlInk"
        />
      </View>
      {error ? (
        <Text className="font-roboto text-[14px] text-lhlDestructiveRed">{error}</Text>
      ) : helper ? (
        <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">{helper}</Text>
      ) : null}
    </View>
  );
}

export default function OrgDuesScreen() {
  const elevation = useElevation();
  const colors = useThemeColors();
  const tabBarOverlap = useTabBarOverlap();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { id } = useLocalSearchParams<{ id: string }>();
  const orgId = Number(id);
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;

  const query = useQuery({
    queryKey: orgKeys.dues(orgId),
    queryFn: () => api.get<OrgDuesResponse>(`/orgs/${orgId}/dues`, { token }),
    enabled: !!token && Number.isFinite(orgId),
  });

  const [draft, setDraft] = useState<Draft | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [confirmEnd, setConfirmEnd] = useState(false);
  // Seed once from the server, during render, like How people join.
  if (!draft && query.data) setDraft(draftFrom(query.data.dues));

  const canManage = query.data?.can_manage ?? false;
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: orgKeys.dues(orgId) });
    // An officer is a member too: their own NEEDS YOU row may change.
    queryClient.invalidateQueries({ queryKey: orgKeys.mineDues() });
  };

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.put(`/orgs/${orgId}/dues`, { token, body }),
    onMutate: () => {
      setError(null);
      setFieldErrors({});
    },
    onSuccess: refresh,
    onError: (err) => {
      const body = err instanceof ApiError ? (err.body as Record<string, unknown> | null) : null;
      const fields = body?.fields as Record<string, string> | undefined;
      if (fields) setFieldErrors(fields);
      else setError(describeError(err, 'Could not save dues. Try again.'));
    },
  });

  // Note 2.
  const end = useMutation({
    mutationFn: () => api.delete(`/orgs/${orgId}/dues`, { token }),
    onSuccess: () => {
      setConfirmEnd(false);
      setDraft(draftFrom(null));
      refresh();
    },
    onError: (err) => setError(describeError(err, 'Could not end the dues period.')),
  });

  const mark = useMutation({
    mutationFn: ({ userId, paid }: { userId: number; paid: boolean }) =>
      paid
        ? api.put(`/orgs/${orgId}/dues/payments/${userId}`, { token })
        : api.delete(`/orgs/${orgId}/dues/payments/${userId}`, { token }),
    onSuccess: refresh,
    onError: (err) => setError(describeError(err, 'Could not update that member.')),
  });

  const submit = () => {
    if (!draft) return;
    const errors: Record<string, string> = {};
    const cents = parseDuesAmount(draft.amount);
    if (cents === null) errors.amount_cents = 'Enter an amount, like 20 or 20.50';
    if (draft.dueDate.trim() && !isDuesDate(draft.dueDate.trim())) {
      errors.due_date = 'Use YYYY-MM-DD, like 2026-12-18';
    }
    const link = checkExternalUrlInput(draft.link);
    if (link.kind === 'invalid') errors.payment_url = link.reason;
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }
    save.mutate({
      amount_cents: cents,
      label: draft.label.trim() || null,
      due_date: draft.dueDate.trim() || null,
      payment_url: link.kind === 'valid' ? link.url : null,
    });
  };

  const data = query.data;

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
      <ScrollView
        className="flex-1"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          gap: 24,
          paddingHorizontal: 20,
          paddingTop: 16,
          paddingBottom: 40 + tabBarOverlap,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          hitSlop={12}
          onPress={() => router.back()}
          className="flex-row items-center gap-[14px] self-start"
        >
          <ArrowLeftIcon width={15} height={15} color={colors.ink} />
          <Text
            accessibilityRole="header"
            className="font-roboto-semibold text-[19px] leading-[28.5px] text-lhlInk"
          >
            Dues
          </Text>
        </Pressable>

        {!draft || !data ? (
          query.isError ? (
            <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
              {describeError(query.error, 'Couldn’t load dues. Go back and try again.')}
            </Text>
          ) : (
            <ActivityIndicator color={colors.brand} />
          )
        ) : (
          <>
            <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
              Loop doesn’t collect money. Members pay through your link, and you mark them paid
              here.{canManage ? '' : ' Only an admin can change the dues.'}
            </Text>

            <Field
              label="Amount ($)"
              value={draft.amount}
              onChangeText={(v) => setDraft({ ...draft, amount: v })}
              placeholder="20"
              editable={canManage}
              keyboardType="decimal-pad"
              error={fieldErrors.amount_cents}
            />
            <Field
              label="Covers"
              value={draft.label}
              onChangeText={(v) => setDraft({ ...draft, label: v })}
              placeholder="Fall semester"
              editable={canManage}
              limit={MAX_DUES_LABEL}
              error={fieldErrors.label}
            />
            <Field
              label="Due date"
              value={draft.dueDate}
              onChangeText={(v) => setDraft({ ...draft, dueDate: v })}
              placeholder="2026-12-18"
              editable={canManage}
              keyboardType="url"
              helper="Optional. YYYY-MM-DD."
              error={fieldErrors.due_date}
            />
            <Field
              label="Payment link"
              value={draft.link}
              onChangeText={(v) => setDraft({ ...draft, link: v })}
              placeholder="https://venmo.com/u/your-org"
              editable={canManage}
              keyboardType="url"
              helper="Your Venmo, form or website. Leave empty if you collect in person."
              error={fieldErrors.payment_url}
            />

            {error ? (
              <Text className="font-roboto text-center text-[14px] text-lhlDestructiveRed">
                {error}
              </Text>
            ) : null}

            {canManage ? (
              <View className="flex-row gap-[8px]">
                <ConsoleButton
                  label={save.isPending ? 'Saving…' : data.dues ? 'Save changes' : 'Set dues'}
                  variant="primary"
                  size="large"
                  disabled={save.isPending}
                  onPress={submit}
                />
                {data.dues ? (
                  <ConsoleButton
                    label={confirmEnd ? (end.isPending ? 'Ending…' : 'Confirm end') : 'End period'}
                    variant="destructive"
                    size="large"
                    disabled={end.isPending}
                    onPress={() => (confirmEnd ? end.mutate() : setConfirmEnd(true))}
                  />
                ) : null}
              </View>
            ) : null}
            {confirmEnd ? (
              <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
                Ending the period clears every paid mark. The next dues you set start with nobody
                paid.
              </Text>
            ) : null}

            {data.dues ? (
              <View className="gap-[12px]">
                <Text className="font-roboto-semibold text-[16px] text-lhlInk">
                  {`Members · ${data.counts.paid} of ${data.counts.members} paid · ${formatDuesAmount(data.dues.amount_cents)}`}
                </Text>
                {data.members.length === 0 ? (
                  <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
                    No members yet.
                  </Text>
                ) : (
                  <View
                    className="overflow-hidden rounded-[16px] border border-lhlBorderSoft bg-lhlSurface"
                    style={elevation.card}
                  >
                    {data.members.map((m, i) => (
                      <View key={m.user.id}>
                        {i > 0 ? <View className="h-px bg-lhlBorderSoft" /> : null}
                        <View className="flex-row items-center gap-[12px] px-[16px] py-[12px]">
                          <View className="flex-1 gap-[2px]">
                            <Text
                              numberOfLines={1}
                              className="font-roboto-semibold text-[16px] text-lhlInk"
                            >
                              {`${m.user.first_name} ${m.user.last_name}`.trim() || m.user.email}
                            </Text>
                            <Text
                              className={`font-roboto text-[14px] ${
                                m.paid ? 'text-lhlSageText' : 'text-lhlSecondaryTextGrey'
                              }`}
                            >
                              {m.paid ? 'Paid' : 'Unpaid'}
                            </Text>
                          </View>
                          <ConsoleToggle
                            value={m.paid}
                            disabled={mark.isPending}
                            onChange={(paid) => mark.mutate({ userId: m.user.id, paid })}
                            accessibilityLabel={`${m.user.first_name} paid`}
                          />
                        </View>
                      </View>
                    ))}
                  </View>
                )}
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
