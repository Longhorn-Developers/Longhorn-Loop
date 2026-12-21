// "Links & contact" in the org management console (LOOP-337): the org's social
// links and its PUBLIC contact email, the two things the org page's social
// squares and "Email the org" read.
//
// ADMIN-ONLY, like the bio: the console renders this only for admins, and every
// write (POST/DELETE /orgs/:id/socials, PUT /orgs/:id/contact-email) re-checks
// the role on the server.
//
// SOCIALS SAVE IMMEDIATELY, the same choice Edit Profile made for a person's
// socials (app/profile/edit.tsx): the add flow already has its own confirm
// step (the URL modal, which probes the link), so a second Save would be a
// button that only exists to be forgotten. The email has a Save, because it is
// a text field and a half-typed address must not go live.
//
// THE CONTACT EMAIL IS NOT THE PRESIDENT EMAIL. organizations.president_email
// is the private verification claim and never leaves the server; this one is
// the address the org chose to publish. The hint under the field says so,
// because an officer filling it in should know it is public.
//
// Reads GET /orgs/:id/profile under orgKeys.publicProfile -- the same entry the
// public page uses, so a save here (which invalidates it) is what visitors see
// next. The console's own header (GET /orgs/:id) carries neither field.

import IconButton from '@/app/components/buttons/IconButton';
import TextInputField from '@/app/components/inputs/TextInputField';
import AddSocialUrlModal from '@/app/components/modals/AddSocialUrlModal';
import ChooseApplicationModal from '@/app/components/modals/ChooseApplicationModal';
import { ApiError, api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { org as orgKeys } from '@/app/lib/queryKeys';
import {
  getSocialPlatformUI,
  type LinkedSocial,
  type SocialPlatformId,
} from '@/app/lib/socialPlatforms';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import { useThemeColors } from '@/app/lib/themeColors';
import LhlPillCross from '@/assets/icons/LhlPillCross';
import { MAX_ORG_SOCIALS, validateContactEmail } from '@/shared/orgContact';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

/** The slice of GET /orgs/:id/profile this editor reads. */
interface ProfileLinks {
  org: { contact_email?: string | null };
  /** Absent from a Worker older than migration 0024. */
  socials?: LinkedSocial[];
}

function apiMessage(err: unknown): string | undefined {
  if (!(err instanceof ApiError) || !err.body || typeof err.body !== 'object') return undefined;
  const body = err.body as Record<string, unknown>;
  const fields = body.fields as Record<string, string> | undefined;
  return (body.message as string | undefined) ?? fields?.contact_email;
}

export default function OrgLinksEditor({ orgId, token }: { orgId: number; token: string | null }) {
  const elevation = useElevation();
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  const [showPicker, setShowPicker] = useState(false);
  const [pendingPlatform, setPendingPlatform] = useState<SocialPlatformId | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailSaved, setEmailSaved] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const profile = useQuery({
    queryKey: orgKeys.publicProfile(orgId),
    queryFn: () => api.get<ProfileLinks>(`/orgs/${orgId}/profile`, { token }),
    enabled: !!token && Number.isFinite(orgId),
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: orgKeys.publicProfile(orgId) });

  const stored = profile.data?.org.contact_email ?? '';
  // null = untouched, so the field follows the server copy until edited.
  const emailValue = email ?? stored;
  const socials = profile.data?.socials ?? [];

  const addSocial = useMutation({
    mutationFn: ({ platform, url }: { platform: SocialPlatformId; url: string }) =>
      api.post(`/orgs/${orgId}/socials`, { token, body: { platform, url } }),
    onSuccess: refresh,
  });

  const removeSocial = useMutation({
    mutationFn: (platform: SocialPlatformId) =>
      api.delete(`/orgs/${orgId}/socials/${platform}`, { token }),
    onSuccess: () => {
      setRemoveError(null);
      refresh();
    },
    onError: () => setRemoveError('Couldn’t remove that link. Try again.'),
  });

  const saveEmail = useMutation({
    mutationFn: (value: string | null) =>
      api.put(`/orgs/${orgId}/contact-email`, { token, body: { contact_email: value } }),
    onSuccess: () => {
      setEmail(null);
      setEmailSaved(true);
      refresh();
    },
    onError: (err) => setEmailError(apiMessage(err) ?? 'Couldn’t save that address. Try again.'),
  });

  // AddSocialUrlModal shows whatever the thrown Error says. The Worker sends
  // the design's copy ("Instagram link was not found", "... already been
  // linked", the cap), so pass that through.
  const handleAddSocial = async (platform: SocialPlatformId, url: string) => {
    try {
      await addSocial.mutateAsync({ platform, url });
    } catch (err) {
      throw new Error(
        apiMessage(err) ??
          `${getSocialPlatformUI(platform)?.label ?? 'That'} link couldn’t be added`,
      );
    }
  };

  const submitEmail = () => {
    setEmailSaved(false);
    // Same rules the server applies, checked first so the field can say why.
    const parsed = validateContactEmail(emailValue);
    if (!parsed.ok) {
      setEmailError(parsed.error);
      return;
    }
    setEmailError(null);
    saveEmail.mutate(parsed.value);
  };

  if (profile.isLoading) return <ActivityIndicator className="mt-[12px]" color={colors.brand} />;
  // An older Worker without the LOOP-337 fields: say nothing rather than
  // offer an editor whose saves 404.
  if (profile.isError || profile.data?.socials === undefined) return null;

  const emailDirty = emailValue.trim().toLowerCase() !== stored;

  return (
    <View
      className="mt-[14px] gap-[12px] rounded-[10px] border border-lhlMutedBorder bg-lhlSurface p-[12px]"
      style={elevation.card}
    >
      <Text className="font-roboto-semibold text-[13px] text-lhlInk">Links & contact</Text>

      <View>
        <Text className="font-roboto-medium text-[12px] text-lhlInk">
          Socials{' '}
          <Text className="font-roboto text-[11px] text-lhlSecondaryTextGrey">
            ({MAX_ORG_SOCIALS} max)
          </Text>
        </Text>
        <View className="mt-[8px] flex-row flex-wrap items-center gap-[10px]">
          {socials.map((social) => {
            const meta = getSocialPlatformUI(social.platform);
            if (!meta) return null;
            const Icon = meta.icon;
            return (
              <View key={social.platform} className="h-[34px] w-[34px]">
                <View
                  accessibilityLabel={`${meta.label} linked`}
                  className="h-[30px] w-[30px] items-center justify-center rounded-[8px] bg-lhlBurntOrange"
                >
                  {/* theme-exempt: white glyph on the filled brand square */}
                  <Icon size={16} color="#FFFFFF" />
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${meta.label}`}
                  hitSlop={hitSlopFor(14, 14)}
                  disabled={removeSocial.isPending}
                  onPress={() => removeSocial.mutate(social.platform)}
                  className="absolute right-0 top-0 h-[14px] w-[14px] items-center justify-center rounded-full bg-lhlDestructiveRed"
                >
                  {/* theme-exempt: cross sits on the filled destructive badge, white in both themes */}
                  <LhlPillCross size={6} color="#FFFFFF" />
                </Pressable>
              </View>
            );
          })}
          {socials.length < MAX_ORG_SOCIALS ? (
            // A 44 box (IconButton, app/lib/sizing.ts) around the 30pt square, so it
            // matches the linked squares beside it; -my keeps the row 34 tall.
            <IconButton
              accessibilityLabel="Add a social link"
              onPress={() => setShowPicker(true)}
              align="start"
              className="-my-[5px]"
            >
              <View className="h-[30px] w-[30px] items-center justify-center rounded-[8px] bg-lhlBurntOrange">
                <Text className="font-roboto text-[16px] leading-[18px] text-white">+</Text>
              </View>
            </IconButton>
          ) : null}
        </View>
        {removeError ? (
          <Text className="font-roboto mt-[6px] text-[12px] text-lhlDestructiveRed">
            {removeError}
          </Text>
        ) : null}
      </View>

      <View>
        <TextInputField
          label="Public contact email"
          value={emailValue}
          onChangeText={(v) => {
            setEmail(v);
            setEmailError(null);
            setEmailSaved(false);
          }}
          placeholder="officers@yourorg.org"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          height={44}
          borderRadius={8}
        />
        <Text
          className={`font-roboto mt-[4px] text-[11px] leading-[14px] ${
            emailError ? 'text-lhlDestructiveRed' : 'text-lhlSecondaryTextGrey'
          }`}
        >
          {emailError ??
            (emailSaved
              ? 'Saved.'
              : 'Shown on your org page as “Email the org”. Leave blank to hide it.')}
        </Text>
        {emailDirty ? (
          <Pressable
            accessibilityRole="button"
            disabled={saveEmail.isPending}
            onPress={submitEmail}
            hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
            className="mt-[8px] min-h-control-sm justify-center self-start rounded-full bg-lhlBurntOrange px-[14px]"
          >
            <Text className="font-roboto-semibold text-control text-white">
              {saveEmail.isPending ? 'Saving…' : 'Save email'}
            </Text>
          </Pressable>
        ) : null}
      </View>

      <ChooseApplicationModal
        visible={showPicker}
        connected={socials.map((s) => s.platform)}
        max={MAX_ORG_SOCIALS}
        onSelect={(platform) => {
          setShowPicker(false);
          setPendingPlatform(platform);
        }}
        onClose={() => setShowPicker(false)}
      />
      <AddSocialUrlModal
        visible={pendingPlatform !== null}
        platform={pendingPlatform}
        onAdd={handleAddSocial}
        onClose={() => setPendingPlatform(null)}
        onBack={() => {
          setPendingPlatform(null);
          setShowPicker(true);
        }}
      />
    </View>
  );
}
