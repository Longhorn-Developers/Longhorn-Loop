// Members segment of the console's People tab (LOOP-378).
//
// Figma: "Org Console · People · Members" 10463:40325. A count head with a
// share button, a search field, All / Active / Casual / Inactive chips with
// counts, then one row per member: initials, name, tier · points (or major ·
// year when the points program is off), and an activity badge.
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
//    can_manage says so). Officers on the roster show their role instead of
//    a menu: they are removed from the team first (DELETE answers 409
//    IS_OFFICER), the same demote-then-remove rule People > Officers follows.
//
// 4. "MAKE OFFICER" HAS NO ENDPOINT of its own. It sends the existing officer
//    invite (POST /orgs/:orgId/invites {email}) to the member's email: they
//    join the team as an editor once they accept, exactly as "+ Add officer"
//    would. The confirm copy says it is an invite so nobody expects an
//    instant promotion.
//
// 5. SHARE is the org link (shareOrg), the frame's way to recruit from the
//    roster screen. Outcome is ignored: the sheet itself is the feedback, and
//    the web fallback copies the link.

import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import { InitialsAvatar, Pill } from '@/app/components/org/console/ConsoleUi';
import { describeError } from '@/app/components/org/console/OrgOfficersSection';
import type { Membership, MembershipsResponse } from '@/app/components/org/console/consoleTypes';
import { ApiError, api } from '@/app/lib/api';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { shareOrg } from '@/app/lib/shareOrg';
import { useThemeColors } from '@/app/lib/themeColors';
import { DotsIcon } from '@/assets/icons/LhlOrgsIcons';
import LhlSearchIcon from '@/assets/icons/LhlSearchIcon';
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

function ActivityBadge({ activity }: { activity: ActivityLevel }) {
  if (activity === 'active') return <Pill label="Active" tone="sage" semibold />;
  if (activity === 'casual') return <Pill label="Casual" tone="warm" semibold />;
  return <Pill label="Inactive" tone="neutral" semibold />;
}

function MemberRow({
  member,
  canManage,
  onMenu,
}: {
  member: Membership;
  canManage: boolean;
  onMenu: () => void;
}) {
  const colors = useThemeColors();
  const officer = member.role !== null;
  return (
    <View className="flex-row items-center gap-[12px] px-[16px] py-[12px]">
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
        <Pill label={member.title || (member.role === 'admin' ? 'Admin' : 'Officer')} tone="tint" />
      ) : (
        <ActivityBadge activity={member.activity} />
      )}
      {/* Note 3: officers get no menu. A same-width spacer keeps the badges
          in one column down the list. */}
      {canManage ? (
        officer ? (
          <View className="h-[24px] w-[24px]" />
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Options for ${member.user.first_name}`}
            hitSlop={10}
            onPress={onMenu}
            className="h-[24px] w-[24px] items-center justify-center"
          >
            <DotsIcon size={16} color={colors.ink} />
          </Pressable>
        )
      ) : null}
    </View>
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
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [filter, setFilter] = useState<ActivityFilter>('all');
  const [menuFor, setMenuFor] = useState<Membership | null>(null);
  const [confirm, setConfirm] = useState<'promote' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const enabled = !!token && Number.isFinite(orgId);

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

  const closeAll = () => {
    setMenuFor(null);
    setConfirm(null);
  };

  // Note 4.
  const promote = useMutation({
    mutationFn: (member: Membership) =>
      api.post(`/orgs/${orgId}/invites`, { token, body: { email: member.user.email } }),
    onMutate: () => setError(null),
    onSuccess: (_data, member) => {
      queryClient.invalidateQueries({ queryKey: orgKeys.members(orgId) });
      setNotice(`Officer invite sent to ${member.user.first_name}.`);
      closeAll();
    },
    onError: (err) => setError(describeError(err, 'That invite could not be sent.')),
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
    <View className="gap-[16px]">
      <View className="flex-row items-center justify-between">
        <Text className="font-roboto-semibold text-[16px] text-lhlInk">
          {counts ? `${counts.all} member${counts.all === 1 ? '' : 's'}` : 'Members'}
        </Text>
        {/* Note 5. */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Share organization link"
          hitSlop={10}
          onPress={() => void shareOrg({ id: orgId, name: orgName })}
          className="h-[24px] w-[24px] items-center justify-center"
        >
          <ShareIcon width={20} height={20} color={colors.ink} />
        </Pressable>
      </View>

      <View className="flex-row items-center gap-[8px] rounded-[8px] border border-lhlBorderSoft bg-lhlSurface px-[16px] py-[12px]">
        <LhlSearchIcon size={15} color={colors.ink} />
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Search members..."
          placeholderTextColor={colors.inkSecondary}
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel="Search members"
          className="font-roboto flex-1 p-0 text-[16px] text-lhlInk"
        />
      </View>

      <View accessibilityRole="tablist" className="flex-row flex-wrap gap-[8px]">
        {FILTERS.map(({ key, label }) => {
          const selected = filter === key;
          const count = counts?.[key];
          return (
            <Pressable
              key={key}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              onPress={() => setFilter(key)}
              className={`rounded-full border px-[12px] py-[6px] ${
                selected
                  ? 'border-lhlBurntOrange bg-lhlBurntOrange'
                  : 'border-lhlBorderSoft bg-lhlSurface'
              }`}
            >
              <Text
                className={`text-[14px] ${
                  selected ? 'font-roboto-medium text-white' : 'font-roboto text-lhlInk'
                }`}
              >
                {count === undefined ? label : `${label} · ${count}`}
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
        <View className="items-center rounded-[16px] border border-lhlBorderSoft bg-lhlSurface px-[16px] py-[24px]">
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
        <View className="overflow-hidden rounded-[16px] border border-lhlBorderSoft bg-lhlSurface">
          {members.map((member, index) => (
            <View key={member.user.id}>
              {index > 0 ? <View className="h-px bg-lhlBorderSoft" /> : null}
              <MemberRow
                member={member}
                canManage={canManage}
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
            ? `Invite ${first} to the officer team?`
            : confirm === 'remove'
              ? `Remove ${first}?`
              : `${first} ${menuFor?.user.last_name ?? ''}`
        }
        body={
          confirm === 'promote'
            ? `We’ll send an officer invite to ${menuFor?.user.email ?? ''}. They join as an editor once they accept.`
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
                      ? 'Sending…'
                      : 'Send invite'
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
        {error ? (
          <Text className="font-roboto text-center text-[12px] text-lhlDestructiveRed">
            {error}
          </Text>
        ) : null}
      </ProfileModal>
    </View>
  );
}
