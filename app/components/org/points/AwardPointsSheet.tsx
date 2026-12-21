// "Award points" sheet (LOOP-383; server POST /orgs/:orgId/points/awards).
//
// Opened from a member row in the console's Points tab and in People ›
// Members. Award / Deduct toggle, an amount, an optional category from the
// org's own list, and a required reason -- the member sees that reason in
// Your Points, so a total that moved with no event behind it still explains
// itself.
//
// Calls that are not obvious from the markup:
//
// 1. THE AMOUNT IS ALWAYS POSITIVE IN THE FIELD; the toggle gives it a sign.
//    Typing "-" on a phone number pad is fiddly and easy to miss, and a sign
//    hidden in the number is the kind of slip that turns +50 into -50.
//
// 2. THE CATEGORY IS A LABEL, not a value: the officer's number is what is
//    awarded, and the category only decides where it shows in "points by
//    category". So the chips show names, not "· 20 pts".
//
// 3. BELOW ZERO IS REFUSED by the server (409 WOULD_GO_NEGATIVE, with the
//    current total) rather than clamped; the error says how much they have,
//    so the officer can deduct that instead.
//
// 4. ON SUCCESS it invalidates pointsAll(orgId) -- tier member counts on the
//    Points tab -- and membershipsAll(orgId), whose rows show tier · points.
//    The member's own Your Points is on THEIR device; it refetches on focus.
//
// 5. CALLERS KEY IT BY THE TARGET (key={target?.id}), so every member the
//    sheet opens on gets a fresh form -- no reset effect, no last member's
//    reason left in the field.

import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import { SegmentedControl } from '@/app/components/org/console/ConsoleUi';
import { describeError } from '@/app/components/org/console/OrgOfficersSection';
import type {
  PointAwardResponse,
  PointsSettingsResponse,
} from '@/app/components/org/points/pointsTypes';
import { ApiError, api } from '@/app/lib/api';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import { useThemeColors } from '@/app/lib/themeColors';
import { MAX_MANUAL_AWARD_POINTS, MAX_MANUAL_AWARD_REASON } from '@/shared/orgPoints';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

export interface AwardTarget {
  id: number;
  first_name: string;
  last_name: string;
}

type Mode = 'award' | 'deduct';

function awardError(err: unknown): string {
  const body = err instanceof ApiError ? (err.body as Record<string, unknown> | null) : null;
  const fields = body?.fields as Record<string, string> | undefined;
  if (fields) return Object.values(fields)[0];
  switch (body?.error) {
    case 'WOULD_GO_NEGATIVE':
      return `That would take them below 0. They have ${String(body.points)} pts.`;
    case 'CANNOT_AWARD_SELF':
      return 'You can’t award points to yourself.';
    case 'POINTS_DISABLED':
      return 'The points program is off.';
    case 'MEMBER_NOT_FOUND':
      return 'They’re no longer a member of this org.';
    default:
      return describeError(err, 'Could not save the points.');
  }
}

export default function AwardPointsSheet({
  orgId,
  token,
  target,
  onClose,
  onAwarded,
}: {
  orgId: number;
  token: string | null;
  /** Null hides the sheet. */
  target: AwardTarget | null;
  onClose: () => void;
  /** After a successful save, e.g. for a confirmation line in the list. */
  onAwarded?: (message: string) => void;
}) {
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<Mode>('award');
  const [amount, setAmount] = useState('');
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Same key as the Points tab and the event category picker: usually cached.
  const settings = useQuery({
    queryKey: orgKeys.pointsSettings(orgId),
    queryFn: () => api.get<PointsSettingsResponse>(`/orgs/${orgId}/points/settings`, { token }),
    enabled: !!token && target !== null,
  });
  const categories = settings.data?.categories ?? [];

  const save = useMutation({
    mutationFn: () =>
      api.post<PointAwardResponse>(`/orgs/${orgId}/points/awards`, {
        token,
        body: {
          user_id: target!.id,
          points: (mode === 'deduct' ? -1 : 1) * Number(amount),
          category_id: categoryId,
          reason: reason.trim(),
        },
      }),
    onMutate: () => setError(null),
    onSuccess: (res) => {
      // Note 4.
      queryClient.invalidateQueries({ queryKey: orgKeys.pointsAll(orgId) });
      queryClient.invalidateQueries({ queryKey: orgKeys.membershipsAll(orgId) });
      const n = Math.abs(res.entry.points);
      const verb = res.entry.points > 0 ? 'Awarded' : 'Deducted';
      onAwarded?.(
        `${verb} ${n} pt${n === 1 ? '' : 's'} ${res.entry.points > 0 ? 'to' : 'from'} ${
          target?.first_name ?? 'them'
        }. They now have ${res.points}${res.tier ? ` (${res.tier.name})` : ''}.`,
      );
      onClose();
    },
    onError: (err) => setError(awardError(err)),
  });

  const n = Number(amount);
  const valid =
    Number.isInteger(n) &&
    n >= 1 &&
    n <= MAX_MANUAL_AWARD_POINTS &&
    reason.trim().length >= 1 &&
    reason.trim().length <= MAX_MANUAL_AWARD_REASON;

  const field =
    'font-roboto rounded-[8px] border border-lhlPlaceholderGrey bg-lhlSurface p-[12px] text-[16px] text-lhlInk';

  return (
    <ProfileModal
      visible={target !== null}
      onDismiss={() => !save.isPending && onClose()}
      dismissOnBackdropPress={!save.isPending}
      wide
      title={target ? `Points for ${target.first_name} ${target.last_name}` : ''}
      body="They’ll see the reason in their points history."
      actions={
        <>
          <ModalAction
            label="Cancel"
            variant="outline"
            disabled={save.isPending}
            onPress={onClose}
          />
          <ModalAction
            label={save.isPending ? 'Saving…' : mode === 'deduct' ? 'Deduct' : 'Award'}
            variant={mode === 'deduct' ? 'destructive' : 'brand'}
            disabled={save.isPending || !valid}
            onPress={() => save.mutate()}
          />
        </>
      }
    >
      <View className="w-full gap-[8px]">
        <SegmentedControl<Mode>
          value={mode}
          onChange={setMode}
          segments={[
            { key: 'award', label: 'Award' },
            { key: 'deduct', label: 'Deduct' },
          ]}
        />
        {/* Note 1: digits only; the toggle is the sign. */}
        <TextInput
          value={amount}
          onChangeText={(v) => setAmount(v.replace(/[^0-9]/g, ''))}
          placeholder="Points"
          placeholderTextColor={colors.inkSecondary}
          keyboardType="number-pad"
          maxLength={String(MAX_MANUAL_AWARD_POINTS).length}
          accessibilityLabel={mode === 'deduct' ? 'Points to deduct' : 'Points to award'}
          className={field}
        />
        {categories.length > 0 ? (
          <View>
            <Text className="font-roboto mb-[6px] text-[12px] text-lhlSecondaryTextGrey">
              Category (optional)
            </Text>
            {/* Note 2: names only. */}
            <View accessibilityRole="radiogroup" className="flex-row flex-wrap gap-[8px]">
              {[{ id: null as number | null, name: 'None' }, ...categories].map((c) => {
                const selected = c.id === categoryId;
                return (
                  <Pressable
                    key={c.id ?? 'none'}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    onPress={() => setCategoryId(c.id)}
                    hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
                    className={`min-h-control-sm justify-center rounded-full border px-[14px] ${
                      selected
                        ? 'border-lhlBurntOrange bg-lhlBurntOrange'
                        : 'border-lhlMutedBorder bg-lhlSurface'
                    }`}
                  >
                    <Text
                      className={`font-roboto text-control ${selected ? 'text-white' : 'text-lhlInk'}`}
                    >
                      {c.name}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}
        <TextInput
          value={reason}
          onChangeText={setReason}
          placeholder="Reason (required)"
          placeholderTextColor={colors.inkSecondary}
          maxLength={MAX_MANUAL_AWARD_REASON}
          multiline
          accessibilityLabel="Reason"
          className={`${field} min-h-[72px]`}
          style={{ textAlignVertical: 'top' }}
        />
        {error ? (
          <Text className="font-roboto text-center text-[12px] text-lhlDestructiveRed">
            {error}
          </Text>
        ) : null}
      </View>
    </ProfileModal>
  );
}
