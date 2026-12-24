// Officers segment of the console's People tab (LOOP-362).
//
// Figma: "Console · People · Officers" 10463:40486. "Officer Team · N" with a
// tinted "+ Add officer" pill, one card per officer (44pt initials, name,
// title, role badge, then what that role can do), and a "Transfer presidency"
// card at the foot. The team is org_members, admin | editor; this was the
// console's old Members tab, moved under People by LOOP-361.
//
// Calls that are not obvious from the markup:
//
// 1. THE PERMISSION LINE IS THE ROLE, NOT PER-PERSON GRANTS. The frame reads
//    like each officer has their own permission set, but org_members has only
//    a role, so the line is derived from it: admins can do everything, editors
//    everything except the team and the org's settings. The frame's "N events
//    · N posts" beside it IS per person: the server counts the org's
//    published events each officer created (events.created_by_user_id) and
//    the org's published posts they authored (GET /members event_count /
//    post_count). Absent from an older Worker, so the counts just don't draw.
//
// 2. THE MANAGEMENT CONTROLS MOVED INTO A SHEET. The old rows carried a swap
//    icon, a trash can and a "+ Add title" link inline; the frame's cards carry
//    none, so tapping a card (admins only) opens a sheet with the same three
//    actions. Removing an admin is still demote-then-remove, and the server
//    still enforces the last-admin rule (LAST_ADMIN, surfaced verbatim).
//
// 3. TRANSFER PRESIDENCY is POST /orgs/:orgId/transfer: the picked officer
//    becomes admin and the caller drops to editor, atomically. It is the one
//    action here the caller cannot undo themselves — afterwards they are an
//    editor and cannot promote themselves back — so it is a pick, then a
//    confirm that says exactly that. Titles are not swapped (the server's
//    call, see its route comment).
//
// Permissions are mirrored from the server, never invented here: GET
// /orgs/:orgId/members returns `can_manage` (admins only), and every
// management control is gated on it. The server re-checks each mutation, so
// hiding a button is presentation only.

import DeleteOrgModal from '@/app/components/org/console/DeleteOrgModal';
import InviteEditorModal from '@/app/components/modals/InviteEditorModal';
import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import TextInputField from '@/app/components/inputs/TextInputField';
import { InitialsAvatar, Pill } from '@/app/components/org/console/ConsoleUi';
import { ApiError, api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import {
  events as eventKeys,
  feed as feedKeys,
  org as orgKeys,
  saved as savedKeys,
  user as userKeys,
} from '@/app/lib/queryKeys';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import { useThemeColors } from '@/app/lib/themeColors';
import TransferIcon from '@/assets/images/transfer.svg';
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
  /** Note 1 in the header. Absent from an older Worker. */
  event_count?: number;
  post_count?: number;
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

/** "3 events · 1 post" (note 1), or null when the Worker sent no counts. */
export function officerActivity(m: Pick<Officer, 'event_count' | 'post_count'>): string | null {
  if (m.event_count === undefined || m.post_count === undefined) return null;
  const n = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;
  return `${n(m.event_count, 'event')} · ${n(m.post_count, 'post')}`;
}

/** Note 1 in the header: what the role allows, in the frame's words. */
export function permissionSummary(role: Officer['role']): string {
  return role === 'admin' ? 'All permissions' : 'Events, check-in, updates, files';
}

function transferErrorMessage(err: unknown): string {
  const code = err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null;
  if (code === 'CANNOT_TRANSFER_TO_SELF') return 'You already hold the presidency.';
  if (code === 'MEMBER_NOT_FOUND' || code === 'TRANSFER_FAILED') {
    return 'That officer is no longer on the team. Nothing changed.';
  }
  return describeError(err, 'Could not transfer the presidency.');
}

export default function OrgOfficersSection({
  orgId,
  orgName,
  token,
  onLeft,
}: {
  orgId: number;
  orgName: string;
  token: string | null;
  /** The caller no longer has a console here: they left, or deleted the org. */
  onLeft: () => void;
}) {
  const elevation = useElevation();
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  const [showInvite, setShowInvite] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [acting, setActing] = useState<Officer | null>(null);
  const [titling, setTitling] = useState<Officer | null>(null);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [transferTo, setTransferTo] = useState<Officer | null>(null);

  const members = useQuery({
    queryKey: orgKeys.members(orgId),
    queryFn: () => api.get<MembersResponse>(`/orgs/${orgId}/members`, { token }),
    enabled: !!token && Number.isFinite(orgId),
  });
  // Same cache entry as the rest of the app's /users/me reads; only the id is
  // needed, to keep the caller out of their own transfer list.
  const me = useQuery({
    queryKey: userKeys.me(),
    queryFn: () => api.get<{ user: { id: number } }>('/users/me', { token }),
    enabled: !!token,
  });
  const canManage = members.data?.can_manage ?? false;
  const officers = members.data?.members ?? [];
  const transferTargets = officers.filter((m) => m.id !== me.data?.user.id);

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

  const transfer = useMutation({
    mutationFn: (userId: number) =>
      api.post(`/orgs/${orgId}/transfer`, { token, body: { user_id: userId } }),
    onSuccess: () => {
      setTransferTo(null);
      invalidateOrg();
      // The caller is an editor now: /orgs/mine carries their role, and the
      // console's management controls all read it.
      queryClient.invalidateQueries({ queryKey: orgKeys.mine() });
    },
    onError: (err) => {
      setTransferTo(null);
      setActionError(transferErrorMessage(err));
    },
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

  const deleteOrg = useMutation({
    mutationFn: (typedName: string) =>
      api.delete(`/orgs/${orgId}`, { token, body: { confirm_name: typedName } }),
    onSuccess: () => {
      setConfirmDelete(false);
      // Leave first: refetching this org's own queries now would 404 on screen.
      onLeft();
      // Its events were cancelled too, so everything that lists events is stale.
      for (const key of [orgKeys.all, feedKeys.all, eventKeys.all, savedKeys.all, userKeys.all]) {
        queryClient.invalidateQueries({ queryKey: key });
      }
    },
  });

  const closeSheet = () => setActing(null);

  return (
    <View className="gap-[12px]">
      <View className="flex-row items-center justify-between">
        <Text className="font-roboto-semibold text-[16px] text-lhlInk">
          Officer Team · {officers.length}
        </Text>
        {canManage ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Add an officer"
            onPress={() => setShowInvite(true)}
            hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
            // Drawn here rather than with <Pill>: Pill is a 22pt status tag, and
            // this is a button, so it gets the compact control size (sizing.ts).
            className="min-h-control-sm justify-center rounded-full bg-lhlBrandTint px-[14px]"
          >
            <Text className="font-roboto text-control text-lhlAccent">+ Add officer</Text>
          </Pressable>
        ) : null}
      </View>

      {actionError ? (
        <Text className="font-roboto text-center text-[12px] text-lhlDestructiveRed">
          {actionError}
        </Text>
      ) : null}

      {members.isLoading ? (
        <ActivityIndicator className="mt-[8px]" color={colors.brand} />
      ) : (
        <>
          {officers.map((m) => (
            <Pressable
              key={m.id}
              accessibilityRole={canManage ? 'button' : undefined}
              accessibilityLabel={canManage ? `Manage ${m.first_name} ${m.last_name}` : undefined}
              disabled={!canManage}
              onPress={() => {
                setActionError(null);
                setActing(m);
              }}
              className="gap-[10px] rounded-[8px] border border-lhlBorderSoft bg-lhlSurface p-[12px]"
              style={elevation.card}
            >
              <View className="flex-row items-center gap-[12px]">
                <InitialsAvatar first={m.first_name} last={m.last_name} size={44} />
                <View className="flex-1 gap-[2px]">
                  <Text numberOfLines={1} className="font-roboto-semibold text-[16px] text-lhlInk">
                    {m.first_name} {m.last_name}
                  </Text>
                  <Text
                    numberOfLines={1}
                    className="font-roboto text-[14px] text-lhlSecondaryTextGrey"
                  >
                    {m.title ?? memberSubtitle(m)}
                  </Text>
                </View>
                {/* The frame sets Admin in Regular on the tint and Editor in
                    SemiBold on sage. */}
                {m.role === 'admin' ? (
                  <Pill label="Admin" tone="tint" />
                ) : (
                  <Pill label="Editor" tone="sage" semibold />
                )}
              </View>
              <View className="flex-row items-center justify-between gap-[8px]">
                <Text
                  numberOfLines={1}
                  className="font-roboto shrink text-[14px] text-lhlSecondaryTextGrey"
                >
                  {permissionSummary(m.role)}
                </Text>
                {officerActivity(m) ? (
                  <Text numberOfLines={1} className="font-roboto text-[14px] text-lhlInk">
                    {officerActivity(m)}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          ))}

          {members.data?.pending_invites.length ? (
            <View className="gap-[4px]">
              <Text className="font-roboto-semibold text-[12px] text-lhlSecondaryTextGrey">
                Pending invites
              </Text>
              {members.data.pending_invites.map((invite) => (
                <Text key={invite.id} className="font-roboto text-[12px] text-lhlSecondaryTextGrey">
                  {invite.email} · {invite.role}
                </Text>
              ))}
            </View>
          ) : null}

          {canManage ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setActionError(null);
                setPicking(true);
              }}
              className="flex-row items-center gap-[12px] rounded-[8px] border border-lhlBorderSoft bg-lhlSurface p-[12px]"
              style={elevation.card}
            >
              <TransferIcon width={13.553} height={12.8037} color={colors.accent} />
              <View className="flex-1 gap-[2px]">
                <Text className="font-roboto-semibold text-[16px] text-lhlInk">
                  Transfer presidency
                </Text>
                <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
                  Hand over ownership at the end of the term
                </Text>
              </View>
            </Pressable>
          ) : null}

          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setActionError(null);
              setConfirmLeave(true);
            }}
            className="mt-[8px] min-h-control items-center justify-center rounded-[8px] border border-lhlDestructiveRed bg-lhlSurface py-[12px]"
          >
            <Text className="font-roboto-semibold text-control text-lhlDestructiveRed">
              Leave Organization
            </Text>
          </Pressable>

          {canManage ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                deleteOrg.reset();
                setConfirmDelete(true);
              }}
              className="min-h-control items-center justify-center py-[12px]"
            >
              <Text className="font-roboto-semibold text-control text-lhlDestructiveRed">
                Delete organization
              </Text>
            </Pressable>
          ) : null}
        </>
      )}

      {/* Note 2: the per-officer actions the old rows drew inline. */}
      <ProfileModal
        visible={acting !== null}
        onDismiss={closeSheet}
        title={acting ? `${acting.first_name} ${acting.last_name}` : ''}
        body={acting ? `${acting.role === 'admin' ? 'Admin' : 'Editor'} · ${acting.email}` : ''}
        actions={
          <View className="w-full gap-[8px]">
            <ModalAction
              fullWidth
              label={acting?.title ? 'Edit title' : 'Add title'}
              onPress={() => {
                const target = acting;
                closeSheet();
                setTitleError(null);
                setTitling(target);
              }}
            />
            <ModalAction
              fullWidth
              label={acting?.role === 'admin' ? 'Make editor' : 'Make admin'}
              disabled={changeRole.isPending}
              onPress={() => {
                if (!acting) return;
                changeRole.mutate({
                  userId: acting.id,
                  role: acting.role === 'admin' ? 'editor' : 'admin',
                });
                closeSheet();
              }}
            />
            {/* Editors only — removing an admin is a deliberate
                demote-then-remove. */}
            {acting?.role === 'editor' ? (
              <ModalAction
                fullWidth
                variant="destructive"
                label="Remove from team"
                disabled={removeMember.isPending}
                onPress={() => {
                  removeMember.mutate(acting.id);
                  closeSheet();
                }}
              />
            ) : null}
            <ModalAction fullWidth variant="ink" label="Cancel" onPress={closeSheet} />
          </View>
        }
      />

      {/* Transfer, step 1: who. */}
      <ProfileModal
        visible={picking}
        onDismiss={() => setPicking(false)}
        wide
        title="Transfer presidency"
        body={
          transferTargets.length > 0
            ? 'Choose the officer who will take over as admin.'
            : 'Add another officer first — presidency can only go to someone already on the team.'
        }
        actions={<ModalAction label="Cancel" variant="outline" onPress={() => setPicking(false)} />}
      >
        <View className="gap-[8px]">
          {transferTargets.map((m) => (
            <Pressable
              key={m.id}
              accessibilityRole="button"
              accessibilityLabel={`Transfer to ${m.first_name} ${m.last_name}`}
              onPress={() => {
                setPicking(false);
                setTransferTo(m);
              }}
              className="flex-row items-center gap-[12px] rounded-[8px] border border-lhlBorderSoft bg-lhlSurface p-[8px]"
            >
              <InitialsAvatar first={m.first_name} last={m.last_name} size={40} />
              <View className="flex-1">
                <Text numberOfLines={1} className="font-roboto-semibold text-[14px] text-lhlInk">
                  {m.first_name} {m.last_name}
                </Text>
                <Text
                  numberOfLines={1}
                  className="font-roboto text-[12px] text-lhlSecondaryTextGrey"
                >
                  {m.title ?? (m.role === 'admin' ? 'Admin' : 'Editor')}
                </Text>
              </View>
            </Pressable>
          ))}
        </View>
      </ProfileModal>

      {/* Transfer, step 2: confirm. Note 3 — the caller can't undo this. */}
      <ProfileModal
        visible={transferTo !== null}
        onDismiss={() => setTransferTo(null)}
        title={`Make ${transferTo?.first_name ?? ''} president?`}
        body={`${transferTo?.first_name ?? 'They'} becomes admin and you become an editor. Only an admin can change it back.`}
        actions={
          <>
            <ModalAction label="Cancel" variant="outline" onPress={() => setTransferTo(null)} />
            <ModalAction
              label={transfer.isPending ? 'Transferring…' : 'Transfer'}
              variant="brand"
              disabled={transfer.isPending}
              onPress={() => {
                if (transferTo) transfer.mutate(transferTo.id);
              }}
            />
          </>
        }
      />

      <OfficerTitleModal
        member={titling}
        saving={setTitle.isPending}
        error={titleError}
        onSave={(title) => {
          if (titling) setTitle.mutate({ userId: titling.id, title });
        }}
        onClose={() => setTitling(null)}
      />

      {/* "+ Add officer" is the Invite Editor flow (LOOP-182): invites land as
          editors, and an admin promotes from the card's sheet. */}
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

      <DeleteOrgModal
        visible={confirmDelete}
        orgName={orgName}
        deleting={deleteOrg.isPending}
        error={
          deleteOrg.error
            ? describeError(deleteOrg.error, 'Could not delete this organization.')
            : null
        }
        onConfirm={(typedName) => deleteOrg.mutate(typedName)}
        onClose={() => setConfirmDelete(false)}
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
