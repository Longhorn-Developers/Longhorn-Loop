// Officers segment of the console's People tab.
//
// The officer team: org_members, admin | editor. This is the console's old
// Members tab moved under People when the console went to six tabs
// (LOOP-361); the markup is unchanged here and is restyled by LOOP-362.
//
// Permissions are mirrored from the server, never invented here: GET
// /orgs/:orgId/members returns `can_manage` (admins only), and every
// management control is gated on it. The server re-checks each mutation, so
// hiding a button is presentation only.

import InviteEditorModal from '@/app/components/modals/InviteEditorModal';
import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import TextInputField from '@/app/components/inputs/TextInputField';
import { ApiError, api } from '@/app/lib/api';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import { InvitePlusIcon, SwapRoleIcon } from '@/assets/icons/LhlOrgIcons';
import TrashIcon from '@/assets/images/trash.svg';
import { MAX_OFFICER_TITLE, validateOfficerTitle } from '@/shared/orgContact';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

export interface Officer {
  id: number;
  first_name: string;
  last_name: string;
  email: string;
  /** Both nullable: a member who skipped those onboarding steps has neither. */
  year_classification: string | null;
  major: string | null;
  role: 'admin' | 'editor';
  /** Officer title ("President"), LOOP-337. Null until an admin sets one. */
  title?: string | null;
}

interface MembersResponse {
  members: Officer[];
  pending_invites: { id: number; email: string; role: string }[];
  role: 'admin' | 'editor';
  can_manage: boolean;
}

export function describeError(err: unknown, fallback: string): string {
  const body = err instanceof ApiError ? (err.body as Record<string, unknown> | null) : null;
  return (body?.message as string) ?? (body?.error as string) ?? fallback;
}

/** Initials disc, matching the frame's monograms rather than Bevo avatars. */
function MemberInitials({ first, last }: { first: string; last: string }) {
  const initials = `${first.trim().charAt(0)}${last.trim().charAt(0)}`.toUpperCase();
  return (
    <View className="h-[36px] w-[36px] items-center justify-center rounded-full bg-lhlSurfaceGrey">
      <Text className="font-roboto-semibold text-[13px] text-lhlAccent">{initials || '?'}</Text>
    </View>
  );
}

/** "Junior · Aerospace Engineering", falling back to the email. */
function memberSubtitle(member: Officer): string {
  const parts = [member.year_classification, member.major].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : member.email;
}

/**
 * The officer-title dialog (LOOP-337). One field; blank clears it, which puts
 * the public People tab back to reading "Admin" / "Editor" for that person.
 * The cap and the whitespace rule are shared/orgContact's, the same ones
 * PUT /orgs/:id/members/:userId/title applies.
 */
export function OfficerTitleModal({
  member,
  saving,
  error,
  onSave,
  onClose,
}: {
  member: Officer | null;
  saving: boolean;
  error: string | null;
  onSave: (title: string | null) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  // Seed on open, during render (React's pattern for state that follows a
  // prop), so the first frame already shows the current title.
  const [seededFor, setSeededFor] = useState<number | null>(null);
  if (member && seededFor !== member.id) {
    setSeededFor(member.id);
    setValue(member.title ?? '');
    setLocalError(null);
  }
  if (!member && seededFor !== null) setSeededFor(null);

  const submit = () => {
    const parsed = validateOfficerTitle(value);
    if (!parsed.ok) {
      setLocalError(parsed.error);
      return;
    }
    onSave(parsed.value);
  };

  return (
    <ProfileModal
      visible={member !== null}
      onDismiss={onClose}
      wide
      title={member ? `${member.first_name}’s title` : 'Title'}
      body="Shown on your org page’s People tab, like “President” or “Events Chair”. Leave blank to show their role instead."
      actions={
        <>
          <ModalAction label="Cancel" variant="outline" onPress={onClose} />
          <ModalAction
            label={saving ? 'Saving…' : 'Save'}
            variant="brand"
            disabled={saving}
            onPress={submit}
          />
        </>
      }
    >
      <TextInputField
        value={value}
        onChangeText={(v) => {
          setValue(v);
          setLocalError(null);
        }}
        placeholder="President"
        maxLength={MAX_OFFICER_TITLE}
        height={44}
        borderRadius={8}
        accessibilityLabel="Officer title"
      />
      {localError || error ? (
        <Text className="font-roboto mt-[6px] text-[12px] text-lhlDestructiveRed">
          {localError ?? error}
        </Text>
      ) : null}
    </ProfileModal>
  );
}

function RoleBadge({ role }: { role: 'admin' | 'editor' }) {
  const isAdmin = role === 'admin';
  return (
    <View
      className={`rounded-full px-[8px] py-[2px] ${isAdmin ? 'bg-lhlInk' : 'bg-lhlSurfaceGrey'}`}
    >
      <Text
        className={`font-roboto-semibold text-[10px] ${
          isAdmin ? 'text-lhlSurface' : 'text-lhlSecondaryTextGrey'
        }`}
      >
        {isAdmin ? 'Admin' : 'Editor'}
      </Text>
    </View>
  );
}

export default function OrgOfficersSection({
  orgId,
  token,
  onLeft,
}: {
  orgId: number;
  token: string | null;
  onLeft: () => void;
}) {
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  const [showInvite, setShowInvite] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [titling, setTitling] = useState<Officer | null>(null);
  const [titleError, setTitleError] = useState<string | null>(null);

  const members = useQuery({
    queryKey: orgKeys.members(orgId),
    queryFn: () => api.get<MembersResponse>(`/orgs/${orgId}/members`, { token }),
    enabled: !!token && Number.isFinite(orgId),
  });
  const canManage = members.data?.can_manage ?? false;

  const invalidateOrg = () => {
    queryClient.invalidateQueries({ queryKey: orgKeys.members(orgId) });
    queryClient.invalidateQueries({ queryKey: orgKeys.detail(orgId) });
  };

  const changeRole = useMutation({
    mutationFn: ({ userId, role }: { userId: number; role: 'admin' | 'editor' }) =>
      api.patch(`/orgs/${orgId}/members/${userId}`, { token, body: { role } }),
    onSuccess: invalidateOrg,
    onError: (err) => setActionError(describeError(err, 'Could not change that role.')),
  });

  // Officer title (LOOP-337). Also drops the public profile, whose People tab
  // reads the title.
  const setTitle = useMutation({
    mutationFn: ({ userId, title }: { userId: number; title: string | null }) =>
      api.put(`/orgs/${orgId}/members/${userId}/title`, { token, body: { title } }),
    onSuccess: () => {
      setTitling(null);
      setTitleError(null);
      invalidateOrg();
      queryClient.invalidateQueries({ queryKey: orgKeys.publicProfile(orgId) });
    },
    onError: (err) => {
      const body = err instanceof ApiError ? (err.body as Record<string, unknown> | null) : null;
      const fields = body?.fields as Record<string, string> | undefined;
      setTitleError(fields?.title ?? describeError(err, 'Could not save that title.'));
    },
  });

  const removeMember = useMutation({
    mutationFn: (userId: number) => api.delete(`/orgs/${orgId}/members/${userId}`, { token }),
    onSuccess: invalidateOrg,
    onError: (err) => setActionError(describeError(err, 'Could not remove that member.')),
  });

  const leaveOrg = useMutation({
    mutationFn: () => api.post(`/orgs/${orgId}/leave`, { token }),
    onSuccess: () => {
      setConfirmLeave(false);
      queryClient.invalidateQueries({ queryKey: orgKeys.all });
      onLeft();
    },
    onError: (err) => {
      setConfirmLeave(false);
      // The common case is LAST_ADMIN, whose message tells the user to promote
      // someone first — surfacing it verbatim beats a generic failure.
      setActionError(describeError(err, 'Could not leave this organization.'));
    },
  });

  return (
    <View>
      <View className="flex-row items-center justify-between">
        <Text className="font-roboto-semibold text-[15px] text-lhlInk">
          Team ({members.data?.members.length ?? 0})
        </Text>
        {canManage ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Invite an editor"
            onPress={() => setShowInvite(true)}
            className="flex-row items-center gap-[5px] rounded-full bg-lhlBurntOrange px-[14px] py-[6px]"
          >
            <InvitePlusIcon size={13} />
            <Text className="font-roboto-semibold text-[12px] text-white">Invite</Text>
          </Pressable>
        ) : null}
      </View>

      {actionError ? (
        <Text className="font-roboto mt-[12px] text-center text-[12px] text-lhlDestructiveRed">
          {actionError}
        </Text>
      ) : null}

      {members.isLoading ? (
        <ActivityIndicator className="mt-[20px]" color={colors.brand} />
      ) : (
        <View className="mt-[12px]">
          {members.data?.members.map((m) => (
            <View
              key={m.id}
              className="mb-[10px] flex-row items-center rounded-[10px] border border-lhlMutedBorder bg-lhlSurface px-[12px] py-[10px]"
            >
              <MemberInitials first={m.first_name} last={m.last_name} />
              <View className="ml-[10px] flex-1">
                <Text numberOfLines={1} className="font-roboto-semibold text-[13px] text-lhlInk">
                  {m.first_name} {m.last_name}
                </Text>
                <Text
                  numberOfLines={1}
                  className="font-roboto mt-[2px] text-[11px] text-lhlSecondaryTextGrey"
                >
                  {memberSubtitle(m)}
                </Text>
                {canManage ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      m.title
                        ? `Edit ${m.first_name}’s title, ${m.title}`
                        : `Add a title for ${m.first_name}`
                    }
                    onPress={() => {
                      setTitleError(null);
                      setTitling(m);
                    }}
                    hitSlop={8}
                    className="mt-[2px] self-start"
                  >
                    <Text
                      numberOfLines={1}
                      className="font-roboto-medium text-[11px] text-lhlAccent"
                    >
                      {m.title ? m.title : '+ Add title'}
                    </Text>
                  </Pressable>
                ) : m.title ? (
                  <Text
                    numberOfLines={1}
                    className="font-roboto-medium mt-[2px] text-[11px] text-lhlInk"
                  >
                    {m.title}
                  </Text>
                ) : null}
              </View>

              <View className="flex-row items-center gap-[8px]">
                <RoleBadge role={m.role} />
                {/* Role swap is admin-only. The server enforces the last-admin
                    rule and returns LAST_ADMIN, surfaced above. */}
                {canManage ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Make ${m.first_name} ${
                      m.role === 'admin' ? 'an editor' : 'an admin'
                    }`}
                    disabled={changeRole.isPending}
                    onPress={() => {
                      setActionError(null);
                      changeRole.mutate({
                        userId: m.id,
                        role: m.role === 'admin' ? 'editor' : 'admin',
                      });
                    }}
                    hitSlop={8}
                  >
                    <SwapRoleIcon size={16} color={colors.accent} />
                  </Pressable>
                ) : null}
                {/* Trash only on editor rows — removing an admin is a
                    deliberate demote-then-remove. */}
                {canManage && m.role === 'editor' ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${m.first_name}`}
                    disabled={removeMember.isPending}
                    onPress={() => {
                      setActionError(null);
                      removeMember.mutate(m.id);
                    }}
                    hitSlop={8}
                  >
                    <TrashIcon width={16} height={16} color={colors.destructive} />
                  </Pressable>
                ) : null}
              </View>
            </View>
          ))}

          {members.data?.pending_invites.length ? (
            <View className="mt-[8px]">
              <Text className="font-roboto-semibold text-[12px] text-lhlSecondaryTextGrey">
                Pending invites
              </Text>
              {members.data.pending_invites.map((invite) => (
                <Text
                  key={invite.id}
                  className="font-roboto mt-[4px] text-[12px] text-lhlSecondaryTextGrey"
                >
                  {invite.email} · {invite.role}
                </Text>
              ))}
            </View>
          ) : null}

          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setActionError(null);
              setConfirmLeave(true);
            }}
            className="mt-[20px] items-center rounded-[10px] border border-lhlDestructiveRed bg-lhlSurface py-[12px]"
          >
            <Text className="font-roboto-semibold text-[13px] text-lhlDestructiveRed">
              Leave Organization
            </Text>
          </Pressable>
        </View>
      )}

      <OfficerTitleModal
        member={titling}
        saving={setTitle.isPending}
        error={titleError}
        onSave={(title) => {
          if (titling) setTitle.mutate({ userId: titling.id, title });
        }}
        onClose={() => setTitling(null)}
      />

      {/* Invite Editor (LOOP-182) wired to its real endpoint. */}
      <InviteEditorModal
        visible={showInvite}
        onClose={() => setShowInvite(false)}
        onInvite={async (email) => {
          try {
            await api.post(`/orgs/${orgId}/invites`, { token, body: { email } });
            queryClient.invalidateQueries({ queryKey: orgKeys.members(orgId) });
          } catch (err) {
            throw new Error(describeError(err, 'That invite could not be sent.'));
          }
        }}
      />

      <ProfileModal
        visible={confirmLeave}
        onDismiss={() => setConfirmLeave(false)}
        title="Leave Organization?"
        body="You'll lose access to this organization's events and analytics."
        actions={
          <>
            <ModalAction label="Cancel" variant="outline" onPress={() => setConfirmLeave(false)} />
            <ModalAction
              label={leaveOrg.isPending ? 'Leaving…' : 'Leave'}
              variant="ink"
              disabled={leaveOrg.isPending}
              onPress={() => leaveOrg.mutate()}
            />
          </>
        }
      />
    </View>
  );
}
