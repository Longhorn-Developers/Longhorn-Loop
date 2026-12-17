// How people join (LOOP-367): the org's join method, edited from People >
// Requests' "Join method" row.
//
// Figma: "Org Console · Join Method (in-app request)" 10463:40814 and
// "(external link)" 10463:40936. GET / PATCH /orgs/:orgId/join-settings
// (LOOP-336); the team can read, only admins can save.
//
// Calls that are not obvious from the markup:
//
// 1. THE LIMITS ARE THE FRAME'S, NOT THE SERVER'S. The frames count the
//    question to 140 and the button label to 24; shared/orgMembership allows
//    200 / 30. The client holds the tighter design limits (the button label
//    has to fit a 222pt button on the org page) and the server keeps its
//    looser ones as the backstop.
//
// 2. ONE QUESTION. The frame's "Add another question" is not built: the
//    schema stores one join_question, and a request stores one answer.
//
// 3. "THEY CONFIRM IN LOOP" is join_external_confirm 'user_confirms'. The
//    frame's subtitle says the officer approves after; the server instead
//    makes them a member on their word (POST /join { confirm_external }), so
//    the subtitle says that. 'officer_adds' means the link alone grants
//    nothing and an admin adds them from People > Members.
//
// 4. Only the fields for the selected method are sent, plus the method, so
//    switching method and back never wipes the other method's settings, and
//    the merged-row rule (external needs a link) is the server's to enforce.
//
// 5. Saving also drops the PUBLIC profile (its `join` block drives the org
//    page's primary button) and the Requests segment's summary line.

import { describeError } from '@/app/components/org/console/OrgOfficersSection';
import {
  ConsoleButton,
  ConsoleRadio,
  ConsoleToggle,
  SegmentedControl,
} from '@/app/components/org/console/ConsoleUi';
import type { JoinSettings, JoinSettingsResponse } from '@/app/components/org/console/consoleTypes';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { ApiError, api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import ExternalLinkIcon from '@/assets/images/external-link.svg';
import { checkExternalUrlInput } from '@/shared/externalUrl';
import type { JoinExternalConfirm, JoinMethod, JoinUrlType } from '@/shared/orgMembership';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

/** Note 1. */
const QUESTION_LIMIT = 140;
const BUTTON_LABEL_LIMIT = 24;

const METHODS: { key: JoinMethod; title: string; body: string }[] = [
  {
    key: 'request',
    title: 'Request in Loop',
    body: 'Users request to join and you approve them here.',
  },
  {
    key: 'external',
    title: 'External link',
    body: 'Send users to your own application form or website.',
  },
  {
    key: 'open',
    title: 'Open to everyone',
    body: 'Anyone can join with one tap. No approval needed.',
  },
];

const CONFIRM_OPTIONS: { key: JoinExternalConfirm; title: string; body: string }[] = [
  {
    key: 'officer_adds',
    title: 'I’ll add them myself',
    body: 'Add accepted users from the roster or by email.',
  },
  {
    // Note 3.
    key: 'user_confirms',
    title: 'They confirm in Loop',
    body: 'Users tap “I applied” after the link and join right away.',
  },
];

/** A grouped white card of rows split by beige hairlines. */
function Group({ children }: { children: React.ReactNode }) {
  const elevation = useElevation();
  const rows = React.Children.toArray(children);
  return (
    <View
      className="overflow-hidden rounded-[16px] border border-lhlBorderSoft bg-lhlSurface"
      style={elevation.card}
    >
      {rows.map((row, i) => (
        <View key={i}>
          {i > 0 ? <View className="h-px bg-lhlBorderSoft" /> : null}
          {row}
        </View>
      ))}
    </View>
  );
}

function RadioRow({
  title,
  body,
  selected,
  disabled,
  onPress,
}: {
  title: string;
  body: string;
  selected: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected, disabled }}
      accessibilityLabel={title}
      disabled={disabled}
      onPress={onPress}
      className="flex-row items-start gap-[12px] px-[16px] py-[14px]"
    >
      <ConsoleRadio selected={selected} />
      <View className="flex-1 gap-[2px]">
        <Text className="font-roboto-semibold text-[16px] text-lhlInk">{title}</Text>
        <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">{body}</Text>
      </View>
    </Pressable>
  );
}

function ToggleRow({
  title,
  body,
  value,
  disabled,
  onChange,
}: {
  title: string;
  body: string;
  value: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <View className="flex-row items-center gap-[12px] px-[16px] py-[14px]">
      <View className="flex-1 gap-[2px]">
        <Text className="font-roboto-semibold text-[16px] text-lhlInk">{title}</Text>
        <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">{body}</Text>
      </View>
      <ConsoleToggle
        value={value}
        onChange={onChange}
        disabled={disabled}
        accessibilityLabel={title}
      />
    </View>
  );
}

/** The frame's input: 12 padding, 8 radius, LHL Light Grey edge, optional counter. */
function Field({
  label,
  value,
  onChangeText,
  placeholder,
  limit,
  editable,
  helper,
  error,
  keyboardType,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  placeholder: string;
  limit?: number;
  editable: boolean;
  helper?: string;
  error?: string | null;
  keyboardType?: 'default' | 'url';
}) {
  const colors = useThemeColors();
  return (
    <View className="gap-[8px]">
      <Text className="font-roboto-semibold text-[16px] text-lhlInk">{label}</Text>
      <View
        className={`flex-row items-center gap-[8px] rounded-[8px] border bg-lhlSurface p-[12px] ${
          error ? 'border-lhlDestructiveRed' : 'border-lhlPlaceholderGrey'
        }`}
      >
        <TextInput
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={colors.inkSecondary}
          maxLength={limit}
          editable={editable}
          autoCapitalize={keyboardType === 'url' ? 'none' : 'sentences'}
          autoCorrect={keyboardType !== 'url'}
          keyboardType={keyboardType === 'url' ? 'url' : 'default'}
          accessibilityLabel={label}
          className="font-roboto flex-1 p-0 text-[16px] text-lhlInk"
        />
        {limit ? (
          <Text className="font-roboto text-[12px] text-lhlSecondaryTextGrey">
            {value.length}/{limit}
          </Text>
        ) : null}
      </View>
      {error ? (
        <Text className="font-roboto text-[14px] text-lhlDestructiveRed">{error}</Text>
      ) : helper ? (
        <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">{helper}</Text>
      ) : null}
    </View>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View className="gap-[12px]">
      <Text className="font-roboto-semibold text-[16px] text-lhlInk">{title}</Text>
      {children}
    </View>
  );
}

export default function JoinSettingsScreen() {
  const elevation = useElevation();
  const colors = useThemeColors();
  const tabBarOverlap = useTabBarOverlap();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { id } = useLocalSearchParams<{ id: string }>();
  const orgId = Number(id);
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;
  const enabled = !!token && Number.isFinite(orgId);

  const query = useQuery({
    queryKey: orgKeys.joinSettings(orgId),
    queryFn: () => api.get<JoinSettingsResponse>(`/orgs/${orgId}/join-settings`, { token }),
    enabled,
  });
  const orgName = useQuery({
    queryKey: orgKeys.detail(orgId),
    queryFn: () => api.get<{ org: { name: string } }>(`/orgs/${orgId}`, { token }),
    enabled,
  }).data?.org.name;

  const [draft, setDraft] = useState<JoinSettings | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // Seed once from the server, during render (React's pattern for state that
  // follows a prop), so the first frame already shows the saved settings.
  if (!draft && query.data) setDraft(query.data.settings);

  const canManage = query.data?.can_manage ?? false;
  const update = (patch: Partial<JoinSettings>) => {
    setSaved(false);
    setDraft((d) => (d ? { ...d, ...patch } : d));
  };

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.patch<JoinSettingsResponse>(`/orgs/${orgId}/join-settings`, { token, body }),
    onMutate: () => {
      setError(null);
      setFieldErrors({});
    },
    onSuccess: (res) => {
      setDraft(res.settings);
      setSaved(true);
      queryClient.setQueryData<JoinSettingsResponse>(orgKeys.joinSettings(orgId), (old) => ({
        settings: res.settings,
        can_manage: old?.can_manage,
      }));
      // Note 5.
      queryClient.invalidateQueries({ queryKey: orgKeys.publicProfile(orgId) });
    },
    onError: (err) => {
      const body = err instanceof ApiError ? (err.body as Record<string, unknown> | null) : null;
      const fields = body?.fields as Record<string, string> | undefined;
      if (fields) setFieldErrors(fields);
      else setError(describeError(err, 'Could not save. Try again.'));
    },
  });

  const submit = () => {
    if (!draft) return;
    // Note 4: the method plus that method's fields.
    const body: Record<string, unknown> = { join_method: draft.join_method };
    if (draft.join_method === 'request') {
      body.join_question = draft.join_question?.trim() || null;
      body.join_question_required = !!draft.join_question?.trim() && draft.join_question_required;
      body.notify_join_requests = draft.notify_join_requests;
    } else if (draft.join_method === 'external') {
      const link = checkExternalUrlInput(draft.join_url ?? '');
      if (link.kind !== 'valid') {
        setFieldErrors({
          join_url: link.kind === 'empty' ? 'Add the link people apply through' : link.reason,
        });
        return;
      }
      body.join_url = link.url;
      body.join_url_type = draft.join_url_type ?? 'form';
      body.join_button_label = draft.join_button_label?.trim() || null;
      body.join_external_confirm = draft.join_external_confirm;
    }
    save.mutate(body);
  };

  const readOnly = !canManage;
  const name = orgName ?? 'us';
  const buttonLabel =
    draft?.join_button_label?.trim() ||
    (draft?.join_url_type === 'website' ? 'Visit website' : 'Apply');
  const linkHost = (() => {
    const link = checkExternalUrlInput(draft?.join_url ?? '');
    if (link.kind !== 'valid') return null;
    return /^https?:\/\/([^/?#]+)/i.exec(link.url)?.[1]?.replace(/^www\./, '') ?? null;
  })();

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
      <ScrollView
        className="flex-1"
        keyboardShouldPersistTaps="handled"
        // Content 10463:40815: 20 sides, 24 between sections.
        contentContainerStyle={{
          gap: 24,
          paddingHorizontal: 20,
          paddingTop: 16,
          // Clear of the floating tab bar: this screen is pushed inside a tab now.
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
            How people join
          </Text>
        </Pressable>

        {!draft ? (
          query.isError ? (
            <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
              Couldn’t load your join settings. Go back and try again.
            </Text>
          ) : (
            <ActivityIndicator color={colors.brand} />
          )
        ) : (
          <>
            {readOnly ? (
              <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
                Only an admin can change how people join.
              </Text>
            ) : null}

            <Section title="Join method">
              <Group>
                {METHODS.map((m) => (
                  <RadioRow
                    key={m.key}
                    title={m.title}
                    body={m.body}
                    selected={draft.join_method === m.key}
                    disabled={readOnly}
                    onPress={() => update({ join_method: m.key })}
                  />
                ))}
              </Group>
            </Section>

            {draft.join_method === 'request' ? (
              <>
                <Section title="Screening question">
                  <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
                    Users answer this when they request to join. You see it on each request.
                  </Text>
                  <Field
                    label="Question"
                    value={draft.join_question ?? ''}
                    onChangeText={(v) => update({ join_question: v })}
                    placeholder={`Why do you want to join ${name}?`}
                    limit={QUESTION_LIMIT}
                    editable={!readOnly}
                    error={fieldErrors.join_question}
                  />
                  <Group>
                    <ToggleRow
                      title="Required"
                      body="Users can’t send a request without answering"
                      value={draft.join_question_required}
                      disabled={readOnly || !draft.join_question?.trim()}
                      onChange={(v) => update({ join_question_required: v })}
                    />
                  </Group>
                </Section>

                {/* Preview (10463:40860): what the request sheet shows. */}
                <Section title="What students see">
                  <View
                    className="gap-[12px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface p-[16px]"
                    style={elevation.card}
                  >
                    <Text className="font-roboto-semibold text-[16px] text-lhlInk">
                      Request to join {orgName ?? 'this org'}
                    </Text>
                    {draft.join_question?.trim() ? (
                      <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
                        {draft.join_question.trim()}
                      </Text>
                    ) : null}
                    {draft.join_question?.trim() ? (
                      <View className="rounded-[8px] bg-lhlSurfaceGrey p-[12px]">
                        <Text className="font-roboto text-[16px] text-lhlSecondaryTextGrey">
                          Your answer{draft.join_question_required ? '' : ' (optional)'}
                        </Text>
                      </View>
                    ) : null}
                    <View className="flex-row" pointerEvents="none">
                      <ConsoleButton label="Send request" variant="primary" onPress={() => {}} />
                    </View>
                  </View>
                </Section>

                <Group>
                  <ToggleRow
                    title="Notify officers"
                    body="Notify admins when a new request comes in"
                    value={draft.notify_join_requests}
                    disabled={readOnly}
                    onChange={(v) => update({ notify_join_requests: v })}
                  />
                </Group>
              </>
            ) : null}

            {draft.join_method === 'external' ? (
              <>
                <Section title="Link type">
                  <SegmentedControl<JoinUrlType>
                    value={draft.join_url_type ?? 'form'}
                    onChange={(v) => {
                      if (!readOnly) update({ join_url_type: v });
                    }}
                    segments={[
                      { key: 'form', label: 'Application form' },
                      { key: 'website', label: 'Website' },
                    ]}
                  />
                </Section>
                <Field
                  label="Link"
                  value={draft.join_url ?? ''}
                  onChangeText={(v) => update({ join_url: v })}
                  placeholder="https://forms.gle/…"
                  editable={!readOnly}
                  keyboardType="url"
                  helper="Opens in the user’s browser."
                  error={fieldErrors.join_url}
                />
                <Field
                  label="Button label"
                  value={draft.join_button_label ?? ''}
                  onChangeText={(v) => update({ join_button_label: v })}
                  placeholder={`Apply to ${name}`}
                  limit={BUTTON_LABEL_LIMIT}
                  editable={!readOnly}
                  error={fieldErrors.join_button_label}
                />
                <Section title="After students apply">
                  <Group>
                    {CONFIRM_OPTIONS.map((o) => (
                      <RadioRow
                        key={o.key}
                        title={o.title}
                        body={o.body}
                        selected={draft.join_external_confirm === o.key}
                        disabled={readOnly}
                        onPress={() => update({ join_external_confirm: o.key })}
                      />
                    ))}
                  </Group>
                </Section>
                {/* Preview (10463:40998). */}
                <Section title="What students see">
                  <View
                    className="gap-[12px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface p-[16px]"
                    style={elevation.card}
                  >
                    <View className="flex-row" pointerEvents="none">
                      <ConsoleButton
                        label={buttonLabel}
                        variant="primary"
                        icon={<ExternalLinkIcon width={16} height={16} />}
                        onPress={() => {}}
                      />
                    </View>
                    <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
                      {linkHost
                        ? `Opens ${linkHost} in the browser`
                        : 'Opens your link in the browser'}
                    </Text>
                  </View>
                </Section>
              </>
            ) : null}

            {error ? (
              <Text className="font-roboto text-center text-[14px] text-lhlDestructiveRed">
                {error}
              </Text>
            ) : null}

            {canManage ? (
              <View className="flex-row">
                <ConsoleButton
                  label={save.isPending ? 'Saving…' : saved ? 'Saved' : 'Save changes'}
                  variant="primary"
                  size="large"
                  disabled={save.isPending}
                  onPress={submit}
                />
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
