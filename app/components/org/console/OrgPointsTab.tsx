// Points tab of the org console (LOOP-379; server LOOP-369 / LOOP-373).
//
// Figma: "Org Console · Points & Status" 10463:42475. Blocks 24 apart:
//   Points program card   light-orange 16-radius card, p16; 20pt orange
//                         title over a 14pt line, the 44x26 switch, and the
//                         "hidden, not deleted" note 12 below
//   Status Tiers          head with an Edit pill, 24, three 75pt tier cards
//                         12 apart (medal dot, 16pt name, "0+ pts", "N members")
//   Points by Event Category  head with "Category +", 20, separate 59pt cards
//                         12 apart (name / rule, "10 pts" pill, chevron)
//   Point requests        a 63pt card: 36pt photo tile, "N waiting for
//                         review", a count badge, chevron
//
// Calls that are not obvious from the markup:
//
// 1. OFF MEANS HIDDEN. With the program off the tab shows the card and
//    nothing else -- the server keeps tiers, categories and every ledger row
//    and hands them back when it is turned on again, which is exactly what
//    the card's note promises. The first enable seeds Bronze / Silver / Gold
//    and five categories (server-side, once).
//
// 2. "N MEMBERS" PER TIER is each tier's `member_count` from GET
//    /points/settings (server-side since LOOP-369's follow-up). It used to be
//    counted here from the whole roster, which meant fetching every member
//    just to draw three numbers.
//
// 3. WRITES ARE ADMIN-ONLY (can_manage). Editors see the tab read-only: no
//    switch, no Edit / Category + pills, rows that do not open. Point
//    requests are reviewed by the whole team, so that row is for everyone.
//
// 4. CATEGORY EDITS ARE NOT RETROACTIVE (server rule): changing a
//    category's points changes what the NEXT check-in earns. The edit sheet
//    says so, so nobody expects old totals to move.
//
// 5. MEMBER POINTS (LOOP-383) lists the roster by total, highest first, each
//    row with an "Award" pill that opens AwardPointsSheet -- awarding by hand
//    is the whole team's (editors too), so unlike the config above it is not
//    gated on can_manage. Never on the viewer's own row (CANNOT_AWARD_SELF).
//    It reads the unfiltered memberships(id, {}) entry People › Members also
//    uses, so switching tabs costs no second request; the frame has no such
//    block, so it sits last, after the program's own configuration, and
//    shows the top MEMBER_PREVIEW until "Show all".

import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import {
  ConsoleSectionHead,
  ConsoleToggle,
  InitialsAvatar,
  Pill,
  SegmentedControl,
} from '@/app/components/org/console/ConsoleUi';
import { describeError } from '@/app/components/org/console/OrgOfficersSection';
import AwardPointsSheet, { type AwardTarget } from '@/app/components/org/points/AwardPointsSheet';
import type { MembershipsResponse } from '@/app/components/org/console/consoleTypes';
import {
  RULE_LABEL,
  TIER_DOT,
  TIER_FILL,
  tierTone,
  type PointCategory,
  type PointRequestsResponse,
  type PointsSettingsResponse,
} from '@/app/components/org/points/pointsTypes';
import { ApiError, api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import { useThemeColors } from '@/app/lib/themeColors';
import ChevronRightIcon from '@/assets/images/chevron-right.svg';
import ImagePlusIcon from '@/assets/images/image-plus.svg';
import {
  MAX_POINT_CATEGORIES,
  MAX_POINT_NAME,
  MAX_POINTS_PER_CATEGORY,
  MAX_TIER_MIN_POINTS,
  MAX_TIERS,
  type PointRule,
} from '@/shared/orgPoints';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';

/** Note 5: rows shown before "Show all". */
const MEMBER_PREVIEW = 10;

function errorMessage(err: unknown, fallback: string): string {
  const body = err instanceof ApiError ? (err.body as Record<string, unknown> | null) : null;
  const fields = body?.fields as Record<string, string> | undefined;
  if (fields) return Object.values(fields)[0];
  const code = body?.error;
  if (code === 'DUPLICATE_MIN_POINTS') return 'Two tiers can’t start at the same points.';
  if (code === 'TOO_MANY_TIERS') return `At most ${MAX_TIERS} tiers.`;
  if (code === 'TOO_MANY_CATEGORIES') return `At most ${MAX_POINT_CATEGORIES} categories.`;
  return describeError(err, fallback);
}

/** A 12-inset, 8-radius light-grey field, as on the Join Method screen. */
function SheetField({
  value,
  onChangeText,
  placeholder,
  numeric,
  label,
  maxLength,
}: {
  value: string;
  onChangeText: (v: string) => void;
  placeholder: string;
  numeric?: boolean;
  label: string;
  maxLength?: number;
}) {
  const colors = useThemeColors();
  return (
    <TextInput
      value={value}
      onChangeText={(v) => onChangeText(numeric ? v.replace(/[^0-9]/g, '') : v)}
      placeholder={placeholder}
      placeholderTextColor={colors.inkSecondary}
      keyboardType={numeric ? 'number-pad' : 'default'}
      maxLength={maxLength ?? (numeric ? 6 : MAX_POINT_NAME)}
      accessibilityLabel={label}
      className="font-roboto rounded-[8px] border border-lhlPlaceholderGrey bg-lhlSurface p-[12px] text-[16px] text-lhlInk"
    />
  );
}

export default function OrgPointsTab({ orgId, token }: { orgId: number; token: string | null }) {
  const elevation = useElevation();
  const colors = useThemeColors();
  const router = useRouter();
  const queryClient = useQueryClient();
  const enabled = !!token && Number.isFinite(orgId);

  const settings = useQuery({
    queryKey: orgKeys.pointsSettings(orgId),
    queryFn: () => api.get<PointsSettingsResponse>(`/orgs/${orgId}/points/settings`, { token }),
    enabled,
  });
  const programOn = settings.data?.settings.enabled ?? false;
  const canManage = settings.data?.can_manage ?? false;

  const requests = useQuery({
    queryKey: orgKeys.pointRequests(orgId, 'pending'),
    queryFn: () =>
      api.get<PointRequestsResponse>(`/orgs/${orgId}/point-requests?status=pending`, { token }),
    enabled: enabled && programOn,
  });

  const [tiersOpen, setTiersOpen] = useState(false);
  const [tierDrafts, setTierDrafts] = useState<
    { id: number | null; name: string; min: string; remove?: boolean }[]
  >([]);
  const [category, setCategory] = useState<{
    id: number | null;
    name: string;
    points: string;
    rule: PointRule;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [awardFor, setAwardFor] = useState<AwardTarget | null>(null);
  const [awardNotice, setAwardNotice] = useState<string | null>(null);
  const [showAllMembers, setShowAllMembers] = useState(false);

  // Note 5: the same unfiltered entry People › Members reads.
  const roster = useQuery({
    queryKey: orgKeys.memberships(orgId, {}),
    queryFn: () => api.get<MembershipsResponse>(`/orgs/${orgId}/memberships`, { token }),
    enabled: enabled && programOn,
  });

  const refreshPoints = () => {
    queryClient.invalidateQueries({ queryKey: orgKeys.pointsAll(orgId) });
    queryClient.invalidateQueries({ queryKey: orgKeys.membershipsAll(orgId) });
  };

  const toggle = useMutation({
    mutationFn: (next: boolean) =>
      api.patch<PointsSettingsResponse>(`/orgs/${orgId}/points/settings`, {
        token,
        body: { enabled: next },
      }),
    onMutate: () => setError(null),
    onSuccess: (res) => {
      queryClient.setQueryData(orgKeys.pointsSettings(orgId), res);
      refreshPoints();
      // My Orgs rows show tier · points, or nothing when the program is off.
      queryClient.invalidateQueries({ queryKey: orgKeys.mine() });
      queryClient.invalidateQueries({ queryKey: orgKeys.joined() });
    },
    onError: (err) => setError(errorMessage(err, 'Could not change the points program.')),
  });

  // The Edit sheet saves every changed tier in order: deletes, then edits,
  // then new ones, so freeing a threshold (delete) happens before another
  // tier moves onto it and trips DUPLICATE_MIN_POINTS.
  const saveTiers = useMutation({
    mutationFn: async () => {
      const original = new Map((settings.data?.tiers ?? []).map((t) => [t.id, t]));
      for (const d of tierDrafts) {
        if (d.id !== null && d.remove) {
          await api.delete(`/orgs/${orgId}/points/tiers/${d.id}`, { token });
        }
      }
      for (const d of tierDrafts) {
        if (d.id === null || d.remove) continue;
        const was = original.get(d.id);
        const name = d.name.trim();
        const min = Number(d.min);
        if (was && (was.name !== name || was.min_points !== min)) {
          await api.patch(`/orgs/${orgId}/points/tiers/${d.id}`, {
            token,
            body: { name, min_points: min },
          });
        }
      }
      for (const d of tierDrafts) {
        if (d.id !== null || d.remove || !d.name.trim()) continue;
        await api.post(`/orgs/${orgId}/points/tiers`, {
          token,
          body: { name: d.name.trim(), min_points: Number(d.min || 0) },
        });
      }
    },
    onMutate: () => setError(null),
    onSuccess: () => setTiersOpen(false),
    onError: (err) => setError(errorMessage(err, 'Could not save the tiers.')),
    // Partial success still changed something, so refresh either way.
    onSettled: refreshPoints,
  });

  const saveCategory = useMutation({
    mutationFn: async (mode: 'save' | 'delete') => {
      if (!category) return;
      if (mode === 'delete' && category.id !== null) {
        await api.delete(`/orgs/${orgId}/points/categories/${category.id}`, { token });
        return;
      }
      const body = {
        name: category.name.trim(),
        points: Number(category.points),
        rule: category.rule,
      };
      if (category.id === null) {
        await api.post(`/orgs/${orgId}/points/categories`, { token, body });
      } else {
        await api.patch(`/orgs/${orgId}/points/categories/${category.id}`, { token, body });
      }
    },
    onMutate: () => setError(null),
    onSuccess: () => setCategory(null),
    onError: (err) => setError(errorMessage(err, 'Could not save the category.')),
    onSettled: refreshPoints,
  });

  if (settings.isLoading) return <ActivityIndicator color={colors.brand} />;
  if (settings.isError || !settings.data) {
    return (
      <Text className="font-roboto text-center text-[14px] text-lhlDestructiveRed">
        {describeError(settings.error, 'Could not load points.')}
      </Text>
    );
  }

  const tiers = [...settings.data.tiers].sort((a, b) => a.min_points - b.min_points || a.id - b.id);
  const categories = settings.data.categories;

  const pending = requests.data?.counts.pending ?? 0;
  const viewerId = settings.data.viewer_user_id;
  const ranked = [...(roster.data?.members ?? [])].sort(
    (a, b) =>
      (b.points ?? 0) - (a.points ?? 0) || a.user.first_name.localeCompare(b.user.first_name),
  );
  const shownMembers = showAllMembers ? ranked : ranked.slice(0, MEMBER_PREVIEW);

  const openTiers = () => {
    setError(null);
    setTierDrafts(tiers.map((t) => ({ id: t.id, name: t.name, min: String(t.min_points) })));
    setTiersOpen(true);
  };
  const openCategory = (c: PointCategory | null) => {
    setError(null);
    setCategory(
      c
        ? { id: c.id, name: c.name, points: String(c.points), rule: c.rule }
        : { id: null, name: '', points: '10', rule: 'auto_checkin' },
    );
  };

  const tierDraftsValid = tierDrafts
    .filter((d) => !d.remove)
    .every(
      (d) =>
        (d.id === null && !d.name.trim()) ||
        (d.name.trim() && Number(d.min) <= MAX_TIER_MIN_POINTS),
    );
  const categoryValid =
    !!category?.name.trim() &&
    Number(category.points) >= 1 &&
    Number(category.points) <= MAX_POINTS_PER_CATEGORY;

  return (
    <View className="gap-[24px]">
      {/* --- Points program (10463:42508) --- */}
      <View className="gap-[12px] rounded-[16px] bg-lhlBrandTint p-[16px]">
        <View className="flex-row items-center gap-[12px]">
          <View className="flex-1 gap-[2px]">
            <Text
              accessibilityRole="header"
              className="font-roboto-semibold text-[20px] text-lhlAccent"
            >
              Points program
            </Text>
            <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
              Members earn status for attending events
            </Text>
          </View>
          <ConsoleToggle
            size="small"
            value={programOn}
            disabled={!canManage || toggle.isPending}
            onChange={(next) => toggle.mutate(next)}
            accessibilityLabel="Points program"
          />
        </View>
        <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
          {canManage
            ? 'Optional. Turn it off any time and points are hidden, not deleted.'
            : 'Only an admin can change the points program.'}
        </Text>
      </View>

      {error && !tiersOpen && !category ? (
        <Text className="font-roboto text-center text-[14px] text-lhlDestructiveRed">{error}</Text>
      ) : null}

      {programOn ? (
        <>
          {/* --- Status Tiers (10463:42516) --- */}
          <View className="gap-[24px]">
            <ConsoleSectionHead
              title="Status Tiers"
              action={
                canManage
                  ? { label: 'Edit', onPress: openTiers, accessibilityLabel: 'Edit status tiers' }
                  : undefined
              }
            />
            <View className="flex-row flex-wrap gap-[12px]">
              {tiers.map((tier) => {
                const tone = tierTone(tier.id, tiers);
                // Note 2. Undefined right after a tier edit, until the refetch.
                const count = tier.member_count;
                return (
                  <View
                    key={tier.id}
                    // Three to a row as in the frame; a fourth wraps.
                    style={{ width: '31.1%' }}
                    className={`h-[75px] rounded-[12px] p-[12px] ${TIER_FILL[tone]}`}
                  >
                    <View className="flex-row items-center gap-[6px]">
                      <View className={`h-[10px] w-[10px] rounded-full ${TIER_DOT[tone]}`} />
                      <Text
                        numberOfLines={1}
                        className="font-roboto-semibold shrink text-[16px] text-lhlInk"
                      >
                        {tier.name}
                      </Text>
                    </View>
                    <Text className="font-roboto mt-[2px] text-[12px] text-lhlSecondaryTextGrey">
                      {tier.min_points}+ pts
                    </Text>
                    <Text className="font-roboto mt-[2px] text-[12px] text-lhlSecondaryTextGrey">
                      {count === undefined ? ' ' : `${count} member${count === 1 ? '' : 's'}`}
                    </Text>
                  </View>
                );
              })}
            </View>
          </View>

          {/* --- Points by Event Category (10463:42539) --- */}
          <View className="gap-[20px]">
            <ConsoleSectionHead
              title="Points by Event Category"
              action={
                canManage && categories.length < MAX_POINT_CATEGORIES
                  ? {
                      label: 'Category +',
                      onPress: () => openCategory(null),
                      accessibilityLabel: 'Add a category',
                    }
                  : undefined
              }
            />
            <View className="gap-[12px]">
              {categories.length === 0 ? (
                <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
                  No categories yet. Add one, then pick it on an event to award its points.
                </Text>
              ) : (
                categories.map((c) => (
                  <Pressable
                    key={c.id}
                    accessibilityRole={canManage ? 'button' : undefined}
                    accessibilityLabel={`${c.name}, ${c.points} points, ${RULE_LABEL[c.rule]}`}
                    disabled={!canManage}
                    onPress={() => openCategory(c)}
                    className="min-h-[59px] flex-row items-center gap-[12px] rounded-[12px] border border-lhlBorderSoft bg-lhlSurface px-[12px]"
                    style={elevation.card}
                  >
                    <View className="flex-1 gap-[2px]">
                      <Text
                        numberOfLines={1}
                        className="font-roboto-semibold text-[16px] text-lhlInk"
                      >
                        {c.name}
                      </Text>
                      <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
                        {RULE_LABEL[c.rule]}
                      </Text>
                    </View>
                    <Pill label={`${c.points} pts`} tone="tint" />
                    <ChevronRightIcon width={18} height={19} color={colors.inkSecondary} />
                  </Pressable>
                ))
              )}
            </View>
          </View>

          {/* --- Point requests (10463:42580) --- */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Point requests, ${pending} waiting for review`}
            onPress={() => router.push(`/org/${orgId}/point-requests`)}
            className="min-h-[63px] flex-row items-center gap-[12px] rounded-[12px] border border-lhlBorderSoft bg-lhlSurface px-[12px]"
            style={elevation.card}
          >
            <View className="h-[36px] w-[36px] items-center justify-center rounded-[8px] bg-lhlBrandTint">
              <ImagePlusIcon width={17} height={17} color={colors.accent} />
            </View>
            <View className="flex-1 gap-[2px]">
              <Text className="font-roboto-semibold text-[16px] text-lhlInk">Point requests</Text>
              <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
                {pending > 0 ? `${pending} waiting for review` : 'Nothing waiting'}
              </Text>
            </View>
            {pending > 0 ? (
              <View className="h-[22px] min-w-[22px] items-center justify-center rounded-full bg-lhlBurntOrange px-[6px]">
                <Text className="font-roboto-semibold text-[12px] text-white">{pending}</Text>
              </View>
            ) : null}
            <ChevronRightIcon width={18} height={19} color={colors.inkSecondary} />
          </Pressable>

          {/* --- Member points (note 5) --- */}
          <View className="gap-[20px]">
            <ConsoleSectionHead
              title="Member Points"
              action={
                ranked.length > MEMBER_PREVIEW
                  ? {
                      label: showAllMembers ? 'Show less' : 'Show all',
                      onPress: () => setShowAllMembers((v) => !v),
                    }
                  : undefined
              }
            />
            {awardNotice ? (
              <Text className="font-roboto text-center text-[12px] text-lhlSageText">
                {awardNotice}
              </Text>
            ) : null}
            {roster.isLoading ? (
              <ActivityIndicator color={colors.brand} />
            ) : ranked.length === 0 ? (
              <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
                No members yet.
              </Text>
            ) : (
              <View
                className="overflow-hidden rounded-[16px] border border-lhlBorderSoft bg-lhlSurface"
                style={elevation.card}
              >
                {shownMembers.map((m, index) => {
                  const pts = m.points ?? 0;
                  const self = m.user.id === viewerId;
                  return (
                    <View key={m.user.id}>
                      {index > 0 ? <View className="h-px bg-lhlBorderSoft" /> : null}
                      <View className="flex-row items-center gap-[12px] px-[16px] py-[12px]">
                        <InitialsAvatar
                          first={m.user.first_name}
                          last={m.user.last_name}
                          size={40}
                        />
                        <View className="flex-1 gap-[2px]">
                          <Text
                            numberOfLines={1}
                            className="font-roboto-semibold text-[16px] text-lhlInk"
                          >
                            {m.user.first_name} {m.user.last_name}
                          </Text>
                          <Text
                            numberOfLines={1}
                            className="font-roboto text-[14px] text-lhlSecondaryTextGrey"
                          >
                            {m.points_status ? `${m.points_status} · ` : ''}
                            {pts} pt{pts === 1 ? '' : 's'}
                          </Text>
                        </View>
                        {self ? null : (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`Award points to ${m.user.first_name} ${m.user.last_name}`}
                            hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
                            onPress={() => {
                              setAwardNotice(null);
                              setAwardFor(m.user);
                            }}
                            // Compact pill (36 + slop, app/lib/sizing.ts); the
                            // frame's 22pt / 12px read as a tag, not a button.
                            className="min-h-control-sm justify-center rounded-full bg-lhlBrandTint px-[14px]"
                          >
                            <Text className="font-roboto text-control text-lhlAccent">Award</Text>
                          </Pressable>
                        )}
                      </View>
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        </>
      ) : null}

      <AwardPointsSheet
        key={awardFor?.id ?? 'closed'}
        orgId={orgId}
        token={token}
        target={awardFor}
        onClose={() => setAwardFor(null)}
        onAwarded={setAwardNotice}
      />

      {/* --- Edit tiers --- */}
      <ProfileModal
        visible={tiersOpen}
        onDismiss={() => !saveTiers.isPending && setTiersOpen(false)}
        title="Status tiers"
        body="A member reaches a tier once their all-time points hit its threshold."
        actions={
          <>
            <ModalAction
              label="Cancel"
              variant="outline"
              disabled={saveTiers.isPending}
              onPress={() => setTiersOpen(false)}
            />
            <ModalAction
              label={saveTiers.isPending ? 'Saving…' : 'Save'}
              variant="brand"
              disabled={saveTiers.isPending || !tierDraftsValid}
              onPress={() => saveTiers.mutate()}
            />
          </>
        }
      >
        <View className="w-full gap-[8px]">
          {tierDrafts.map((d, i) =>
            d.remove ? null : (
              <View key={d.id ?? `new-${i}`} className="flex-row items-center gap-[8px]">
                <View className="flex-1">
                  <SheetField
                    label="Tier name"
                    value={d.name}
                    placeholder="Tier name"
                    onChangeText={(name) =>
                      setTierDrafts((all) => all.map((t, j) => (j === i ? { ...t, name } : t)))
                    }
                  />
                </View>
                <View className="w-[84px]">
                  <SheetField
                    label="Points to reach"
                    value={d.min}
                    placeholder="0"
                    numeric
                    onChangeText={(min) =>
                      setTierDrafts((all) => all.map((t, j) => (j === i ? { ...t, min } : t)))
                    }
                  />
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${d.name || 'tier'}`}
                  className="min-h-tap justify-center"
                  onPress={() =>
                    setTierDrafts((all) =>
                      d.id === null
                        ? all.filter((_, j) => j !== i)
                        : all.map((t, j) => (j === i ? { ...t, remove: true } : t)),
                    )
                  }
                >
                  <Text className="font-roboto text-control text-lhlDestructiveRed">Remove</Text>
                </Pressable>
              </View>
            ),
          )}
          {tierDrafts.filter((d) => !d.remove).length < MAX_TIERS ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setTierDrafts((all) => [...all, { id: null, name: '', min: '' }])}
              hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
              className="min-h-control-sm justify-center self-start rounded-full bg-lhlBrandTint px-[14px]"
            >
              <Text className="font-roboto text-control text-lhlAccent">+ Add tier</Text>
            </Pressable>
          ) : null}
          {error ? (
            <Text className="font-roboto text-center text-[12px] text-lhlDestructiveRed">
              {error}
            </Text>
          ) : null}
        </View>
      </ProfileModal>

      {/* --- Add / edit category (note 4) --- */}
      <ProfileModal
        visible={category !== null}
        onDismiss={() => !saveCategory.isPending && setCategory(null)}
        title={category?.id === null ? 'New category' : 'Edit category'}
        body={
          category?.id === null
            ? 'Pick it on an event to award these points.'
            : 'Changes apply to future check-ins and requests, not points already earned.'
        }
        actions={
          <>
            {category?.id !== null ? (
              <ModalAction
                label="Delete"
                variant="destructive"
                disabled={saveCategory.isPending}
                onPress={() => saveCategory.mutate('delete')}
              />
            ) : (
              <ModalAction
                label="Cancel"
                variant="outline"
                disabled={saveCategory.isPending}
                onPress={() => setCategory(null)}
              />
            )}
            <ModalAction
              label={saveCategory.isPending ? 'Saving…' : 'Save'}
              variant="brand"
              disabled={saveCategory.isPending || !categoryValid}
              onPress={() => saveCategory.mutate('save')}
            />
          </>
        }
      >
        {category ? (
          <View className="w-full gap-[8px]">
            <SheetField
              label="Category name"
              value={category.name}
              placeholder="Workshops"
              onChangeText={(name) => setCategory((c) => (c ? { ...c, name } : c))}
            />
            <SheetField
              label="Points"
              value={category.points}
              placeholder="10"
              numeric
              maxLength={4}
              onChangeText={(points) => setCategory((c) => (c ? { ...c, points } : c))}
            />
            <SegmentedControl<PointRule>
              value={category.rule}
              onChange={(rule) => setCategory((c) => (c ? { ...c, rule } : c))}
              segments={[
                { key: 'auto_checkin', label: 'On check-in' },
                { key: 'photo_proof', label: 'Photo proof' },
              ]}
            />
            {error ? (
              <Text className="font-roboto text-center text-[12px] text-lhlDestructiveRed">
                {error}
              </Text>
            ) : null}
          </View>
        ) : null}
      </ProfileModal>
    </View>
  );
}
