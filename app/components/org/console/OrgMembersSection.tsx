// Members segment of the console's People tab (LOOP-378).
//
// Figma: "Org Console · People · Members" 10463:40325. A search field with a
// share button beside it, All / Active / Casual / Inactive chips with counts,
// then one row per member: initials, name, tier · points (or major · year
// when the points program is off), and an activity badge. The three blocks
// sit 24 apart (search row y=233, chips 302, list 360 in the frame).
//
// Calls that are not obvious from the markup:
//
// 1. FILTERING IS SERVER-SIDE. GET /orgs/:orgId/memberships takes q and
//    activity, and its `counts` are always over the whole roster — so the
//    chips keep their numbers while a search narrows the list. The search is
//    debounced (300ms) and the previous page is kept as placeholder data so
//    the list does not blank between keystrokes. With no filter the key is
//    memberships(id, {}) — the same entry the People tab's segment label
//    reads, so opening the segment costs no second request.
//
// 2. ACTIVITY is check-ins in the last 60 days (shared/orgMembership):
//    3+ Active, 1-2 Casual, 0 Inactive. Computed by the route, not here.
//
// 3. THE ROW MENU is admin-only (POST/DELETE memberships are; the route's
//    can_manage says so). The frame draws no menu glyph -- the badge sits
//    16 from the card edge -- so for an admin the whole row is the button
//    and opens the sheet. Officers on the roster show their role instead and
//    are not tappable: they are removed from the team first (DELETE answers
//    409 IS_OFFICER), the same demote-then-remove rule People > Officers
//    follows.
//
// 4. "MAKE OFFICER" promotes in place: POST /orgs/:orgId/members {user_id,
//    role:'editor'} (admin only) adds them to the officer team at once and
//    sends them an org_role_change notification. It used to send the email
//    invite, which made an existing member accept an invite to an org they
//    were already in; invites remain for people who are not members yet
//    (People > Officers' "+ Add officer"). Editor, not admin: admin is a
//    second step from People > Officers, where the role is changed.
//
// 5. SHARE (the 44pt square right of the search field, 10463:40368) is the
//    org link (shareOrg), the frame's way to recruit from the roster screen. Outcome is ignored: the sheet itself is the feedback, and
//    the web fallback copies the link.
//
// 6. "AWARD POINTS" (LOOP-383) is the whole TEAM's, editors included, and
//    works on officers too -- only never on your own row (the server's
//    CANNOT_AWARD_SELF; viewer_user_id comes from the points settings read).
//    So a row is tappable when it has a menu (note 3) OR can be awarded. For
//    an admin on a non-officer row the menu gains "Award points"; everywhere
//    else the tap opens the award sheet directly, rather than a menu of one.
//
// 6. "AWARD POINTS" (LOOP-383) is the whole TEAM's, editors included, and
//    works on officers too -- only never on your own row (the server's
//    CANNOT_AWARD_SELF; viewer_user_id comes from the points settings read).
//    So a row is tappable when it has a menu (note 3) OR can be awarded. For
//    an admin on a non-officer row the menu gains "Award points"; everywhere
//    else the tap opens the award sheet directly, rather than a menu of one.
//
// 7. DUES (LOOP-340) sit on top of the roster because marking paid is a
//    roster job: the row opens org/[id]/dues, where admins set the amount and
//    payment link and the team marks members paid. Tracking only -- Loop
//    never processes the payment (shared/orgDues.ts).

import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import { InitialsAvatar, Pill } from '@/app/components/org/console/ConsoleUi';
import { describeError } from '@/app/components/org/console/OrgOfficersSection';
import type { Membership, MembershipsResponse } from '@/app/components/org/console/consoleTypes';
import AwardPointsSheet, { type AwardTarget } from '@/app/components/org/points/AwardPointsSheet';
import type { OrgDuesResponse } from '@/app/(tabs)/(home,explore,orgs,profile)/org/[id]/dues';
import { formatDuesAmount } from '@/shared/orgDues';
import { useRouter } from 'expo-router';
import type { PointsSettingsResponse } from '@/app/components/org/points/pointsTypes';
import { ApiError, api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { shareOrg } from '@/app/lib/shareOrg';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import { useThemeColors } from '@/app/lib/themeColors';
import ShareIcon from '@/assets/images/share.svg';
import type { ActivityLevel } from '@/shared/orgMembership';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';

type ActivityFilter = 'all' | ActivityLevel;

const FILTERS: { key: ActivityFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'active', label: 'Active' },
  { key: 'casual', label: 'Casual' },
  { key: 'inactive', label: 'Inactive' },
];

/** "Gold · 120 pts" when points are on, else "Aerospace Eng · Junior", else email. */
function memberSubtitle(member: Membership): string {
  if (member.points !== null) {
    const pts = `${member.points} pt${member.points === 1 ? '' : 's'}`;
    return member.points_status ? `${member.points_status} · ${pts}` : pts;
  }
  const parts = [member.user.major, member.user.year_classification].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : member.user.email;
}

/**
 * The frame's three badges (10463:40386 / 40404 / 40413): Active on light
 * orange, Casual on the warm grey groove, Inactive on light red.
 */
function ActivityBadge({ activity }: { activity: ActivityLevel }) {
  if (activity === 'active') return <Pill label="Active" tone="tint" />;
  if (activity === 'casual') return <Pill label="Casual" tone="neutral" />;
  return <Pill label="Inactive" tone="danger" />;
}

/** Row 10463:40380: 64 tall -- 12 / 40pt avatar / 12, 16 sides, 12 gaps. */
function MemberRow({
  member,
  canManage,
  canAward,
  onMenu,
  onAward,
}: {
  member: Membership;
  canManage: boolean;
  /** Note 6. */
  canAward: boolean;
  onMenu: () => void;
  onAward: () => void;
}) {
  const officer = member.role !== null;
  const hasMenu = canManage && !officer;
  const tappable = hasMenu || canAward;
  const name = `${member.user.first_name} ${member.user.last_name}`;
  return (
    <Pressable
      accessibilityRole={tappable ? 'button' : undefined}
      accessibilityLabel={
        hasMenu ? `${name}, options` : canAward ? `${name}, award points` : undefined
      }
      disabled={!tappable}
      onPress={hasMenu ? onMenu : onAward}
      className="flex-row items-center gap-[12px] px-[16px] py-[12px]"
    >
      <InitialsAvatar first={member.user.first_name} last={member.user.last_name} size={40} />
      <View className="flex-1 gap-[2px]">
        <Text numberOfLines={1} className="font-roboto-semibold text-[16px] text-lhlInk">
          {member.user.first_name} {member.user.last_name}
        </Text>
        <Text numberOfLines={1} className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
          {memberSubtitle(member)}
        </Text>
      </View>
      {officer ? (
        <Pill label={member.title || (member.role === 'admin' ? 'Admin' : 'Officer')} tone="warm" />
      ) : (
        <ActivityBadge activity={member.activity} />
      )}
    </Pressable>
  );
}

export default function OrgMembersSection({
  orgId,
  orgName,
  token,
}: {
  orgId: number;
  orgName: string;
  token: string | null;
}) {
  const elevation = useElevation();
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [filter, setFilter] = useState<ActivityFilter>('all');
  const [menuFor, setMenuFor] = useState<Membership | null>(null);
  const [confirm, setConfirm] = useState<'promote' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [awardFor, setAwardFor] = useState<AwardTarget | null>(null);
  const enabled = !!token && Number.isFinite(orgId);
  const router = useRouter();
  // Note 7: the Dues row's summary; the same entry the Dues screen opens on.
  const dues = useQuery({
    queryKey: orgKeys.dues(orgId),
    queryFn: () => api.get<OrgDuesResponse>(`/orgs/${orgId}/dues`, { token }),
    enabled,
  });

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  // Note 1: only non-empty params, so the unfiltered key matches the tab's.
  const params: Record<string, string> = {};
  if (debounced) params.q = debounced;
  if (filter !== 'all') params.activity = filter;
  const qs = new URLSearchParams(params).toString();

  const roster = useQuery({
    queryKey: orgKeys.memberships(orgId, params),
    queryFn: () =>
      api.get<MembershipsResponse>(`/orgs/${orgId}/memberships${qs ? `?${qs}` : ''}`, { token }),
    enabled,
    placeholderData: keepPreviousData,
  });

  const counts = roster.data?.counts;
  const members = roster.data?.members ?? [];
  const canManage = roster.data?.can_manage ?? false;
  const pointsOn = roster.data?.points_enabled ?? false;

  // Note 6: only for viewer_user_id; the same key the Points tab reads.
  const pointsSettings = useQuery({
    queryKey: orgKeys.pointsSettings(orgId),
    queryFn: () => api.get<PointsSettingsResponse>(`/orgs/${orgId}/points/settings`, { token }),
    enabled: enabled && pointsOn,
  });
  const viewerId = pointsSettings.data?.viewer_user_id ?? null;
  const canAward = (member: Membership) =>
    pointsOn && viewerId !== null && member.user.id !== viewerId;
  const openAward = (member: Membership) => {
    setNotice(null);
    setMenuFor(null);
    setConfirm(null);
    setAwardFor(member.user);
  };

  const closeAll = () => {
    setMenuFor(null);
    setConfirm(null);
  };

  // Note 4.
  const promote = useMutation({
    mutationFn: (member: Membership) =>
      api.post(`/orgs/${orgId}/members`, {
        token,
        body: { user_id: member.user.id, role: 'editor' },
      }),
    onMutate: () => setError(null),
    onSuccess: (_data, member) => {
      queryClient.invalidateQueries({ queryKey: orgKeys.members(orgId) });
      queryClient.invalidateQueries({ queryKey: orgKeys.membershipsAll(orgId) });
      setNotice(`${member.user.first_name} is now an officer (editor).`);
      closeAll();
    },
    onError: (err) => {
      const code = err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null;
      setError(
        code === 'ALREADY_OFFICER'
          ? 'They’re already on the officer team.'
          : code === 'MEMBERSHIP_NOT_FOUND' || code === 'PROMOTE_FAILED'
            ? 'They’re no longer a member of this org.'
            : describeError(err, 'Could not make them an officer.'),
      );
    },
  });

  const remove = useMutation({
    mutationFn: (member: Membership) =>
      api.delete(`/orgs/${orgId}/memberships/${member.user.id}`, { token }),
    onMutate: () => setError(null),
    onSuccess: (_data, member) => {
      queryClient.invalidateQueries({ queryKey: orgKeys.membershipsAll(orgId) });
      setNotice(`${member.user.first_name} was removed.`);
      closeAll();
    },
    onError: (err) => {
      const code = err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null;
      setError(
        code === 'IS_OFFICER'
          ? 'They’re on the officer team. Remove them from Officers first.'
          : describeError(err, 'Could not remove that member.'),
      );
    },
  });

  const busy = promote.isPending || remove.isPending;
  const first = menuFor?.user.first_name ?? '';

  return (
    <View className="gap-[24px]">
      {/* Note 7. */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Dues"
        onPress={() => router.push(`/org/${orgId}/dues`)}
        className="flex-row items-center justify-between rounded-[16px] border border-lhlBorderSoft bg-lhlSurface px-[16px] py-[14px]"
        style={elevation.card}
      >
        <View className="flex-1 gap-[2px]">
          <Text className="font-roboto-semibold text-[16px] text-lhlInk">Dues</Text>
          <Text numberOfLines={1} className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
            {dues.data?.dues
              ? `${formatDuesAmount(dues.data.dues.amount_cents)}${
                  dues.data.dues.label ? ` · ${dues.data.dues.label}` : ''
                } · ${dues.data.counts.unpaid} unpaid`
              : 'Track who has paid. Loop never handles the money.'}
          </Text>
        </View>
        <Text className="font-roboto-medium text-[14px] text-lhlAccent">
          {dues.data?.dues ? 'Manage' : 'Set up'}
        </Text>
      </Pressable>

      {/* Search row 10463:40365: a 45pt field (12 inset + 1 edge, 16pt
          placeholder, no glyph in the frame) and the 44pt share square 8 to
          its right. */}
      <View className="flex-row items-center gap-[8px]">
        <View className="h-[45px] flex-1 justify-center rounded-[8px] border border-lhlBorderSoft bg-lhlSurface px-[12px]">
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search members"
            placeholderTextColor={colors.inkSecondary}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="Search members"
            className="font-roboto p-0 text-[16px] text-lhlInk"
          />
        </View>
        {/* Note 5. */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Share organization link"
          onPress={() => void shareOrg({ id: orgId, name: orgName })}
          className="h-[44px] w-[44px] items-center justify-center rounded-[8px] border border-lhlBorderSoft bg-lhlSurface"
        >
          <ShareIcon width={16} height={18} color={colors.ink} />
        </Pressable>
      </View>

      {/* Filters 10463:40370: 14pt chips 8 apart, "All 142" with no dot.
          The selected chip is a borderless orange pill, the rest white pills
          with a 1pt beige edge, which is why the two classes differ by the
          border alone. Both are compact chips (36 + slop to 44,
          app/lib/sizing.ts) rather than the frame's 32 / 34. */}
      <View accessibilityRole="tablist" className="flex-row flex-wrap items-start gap-[8px]">
        {FILTERS.map(({ key, label }) => {
          const selected = filter === key;
          const count = counts?.[key];
          return (
            <Pressable
              key={key}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              onPress={() => setFilter(key)}
              hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
              className={`min-h-control-sm justify-center rounded-full px-[14px] ${
                selected ? 'bg-lhlBurntOrange' : 'border border-lhlBorderSoft bg-lhlSurface'
              }`}
            >
              <Text
                className={`text-control ${
                  selected ? 'font-roboto-medium text-white' : 'font-roboto text-lhlInk'
                }`}
              >
                {count === undefined ? label : `${label} ${count}`}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {notice ? (
        <Text className="font-roboto text-center text-[12px] text-lhlSageText">{notice}</Text>
      ) : null}

      {roster.isLoading ? (
        <ActivityIndicator color={colors.brand} />
      ) : roster.isError ? (
        <Text className="font-roboto text-center text-[14px] text-lhlDestructiveRed">
          {describeError(roster.error, 'Could not load members.')}
        </Text>
      ) : members.length === 0 ? (
        <View
          className="items-center rounded-[16px] border border-lhlBorderSoft bg-lhlSurface px-[16px] py-[24px]"
          style={elevation.card}
        >
          <Text className="font-roboto-semibold text-center text-[16px] text-lhlInk">
            {counts?.all === 0 ? 'No members yet' : 'No one matches'}
          </Text>
          <Text className="font-roboto mt-[4px] text-center text-[14px] text-lhlSecondaryTextGrey">
            {counts?.all === 0
              ? 'Share your org link, and everyone who joins shows up here.'
              : debounced
                ? `No member matches “${debounced}”.`
                : 'No members at this activity level.'}
          </Text>
        </View>
      ) : (
        <View
          className="overflow-hidden rounded-[16px] border border-lhlBorderSoft bg-lhlSurface"
          style={elevation.card}
        >
          {members.map((member, index) => (
            <View key={member.user.id}>
              {index > 0 ? <View className="h-px bg-lhlBorderSoft" /> : null}
              <MemberRow
                member={member}
                canManage={canManage}
                canAward={canAward(member)}
                onAward={() => openAward(member)}
                onMenu={() => {
                  setError(null);
                  setNotice(null);
                  setConfirm(null);
                  setMenuFor(member);
                }}
              />
            </View>
          ))}
        </View>
      )}

      {/* Row menu, then a confirm step in the same sheet (notes 3 and 4). */}
      <ProfileModal
        visible={menuFor !== null}
        onDismiss={() => !busy && closeAll()}
        title={
          confirm === 'promote'
            ? `Make ${first} an officer?`
            : confirm === 'remove'
              ? `Remove ${first}?`
              : `${first} ${menuFor?.user.last_name ?? ''}`
        }
        body={
          confirm === 'promote'
            ? 'They join the officer team as an editor right away, with access to events, check-in, updates and files.'
            : confirm === 'remove'
              ? 'They’ll no longer be a member. They can ask to join again.'
              : menuFor
                ? `${menuFor.checkins_60d} check-in${menuFor.checkins_60d === 1 ? '' : 's'} in the last 60 days.`
                : undefined
        }
        actions={
          confirm === null ? (
            <>
              <ModalAction
                label="Make officer"
                variant="outline"
                onPress={() => setConfirm('promote')}
              />
              <ModalAction
                label="Remove"
                variant="destructive"
                onPress={() => setConfirm('remove')}
              />
            </>
          ) : (
            <>
              <ModalAction
                label="Cancel"
                variant="outline"
                disabled={busy}
                onPress={() => setConfirm(null)}
              />
              <ModalAction
                label={
                  confirm === 'promote'
                    ? promote.isPending
                      ? 'Saving…'
                      : 'Make officer'
                    : remove.isPending
                      ? 'Removing…'
                      : 'Remove'
                }
                variant={confirm === 'promote' ? 'brand' : 'destructive'}
                disabled={busy}
                onPress={() => {
                  if (!menuFor) return;
                  if (confirm === 'promote') promote.mutate(menuFor);
                  else remove.mutate(menuFor);
                }}
              />
            </>
          )
        }
      >
        {/* Note 6: its own full-width row, since the action row holds two. */}
        {confirm === null && menuFor && canAward(menuFor) ? (
          <View className="w-full flex-row">
            <ModalAction
              label="Award points"
              variant="brand"
              fullWidth
              onPress={() => openAward(menuFor)}
            />
          </View>
        ) : null}
        {error ? (
          <Text className="font-roboto text-center text-[12px] text-lhlDestructiveRed">
            {error}
          </Text>
        ) : null}
      </ProfileModal>

      <AwardPointsSheet
        key={awardFor?.id ?? 'closed'}
        orgId={orgId}
        token={token}
        target={awardFor}
        onClose={() => setAwardFor(null)}
        onAwarded={setNotice}
      />
    </View>
  );
}
