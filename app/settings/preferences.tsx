// Settings page shell (LOOP-184, build steps 2–7 — Figma Settings frame).
//
// Search field over collapsible accordion sections: Preferences,
// Notifications, Support & About, Account.
//
// The search filters *rows*, not sections: typing "dark" should surface the
// Dark Mode toggle wherever it lives, without the user knowing which section
// it's in. Sections with no matching rows collapse away entirely, and matching
// sections auto-expand — a search that leaves everything folded shut would be
// useless.
//
// Notification rows here coordinate with LOOP-125: that ticket owns when each
// notification fires, these are the stored preferences behind it.
//
// Account actions (LOOP-131). Log Out is a local teardown and finishes in the
// modal at the bottom of this file. Delete Account cannot: it is irreversible
// and needs proof the person holding the session also holds the mailbox, so
// this screen only opens the confirm dialog and requests an emailed code. The
// code entry and the delete itself are app/settings/delete-account.tsx.

import {
  openSitePage,
  PRIVACY_POLICY_URL,
  SUPPORT_URL,
  TERMS_URL,
  webAnchorProps,
} from '@/app/config/links';
import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import DeleteAccountModal from '@/app/components/modals/DeleteAccountModal';
import TextInputField from '@/app/components/inputs/TextInputField';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { ApiError, api } from '@/app/lib/api';
import { settings as settingsKeys } from '@/app/lib/queryKeys';
import { useAppTheme } from '@/app/context/ThemeContext';
import {
  getPushPermission,
  pushAvailable,
  registerForPush,
  requestPushPermission,
  unregisterPush,
  type PushPermission,
} from '@/app/lib/push';
import { GLASS_TAB_BAR_SUPPORTED } from '@/app/lib/glassTabBar';
import {
  setLiquidGlassTabBarPreference,
  useLiquidGlassTabBarPreference,
} from '@/app/lib/glassTabBarPreference';
import type { ThemePreference } from '@/app/lib/themePreference';
import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import IconButton from '@/app/components/buttons/IconButton';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import LhlSearchIcon from '@/assets/icons/LhlSearchIcon';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import React, { useMemo, useState, useEffect } from 'react';
import {
  ActivityIndicator,
  AppState,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Switch,
  Text,
  View,
} from 'react-native';
import LhlCaretDownIcon from '@/assets/icons/LhlCaretDownIcon';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useElevation } from '@/app/lib/elevation';
import { useThemeColors } from '@/app/lib/themeColors';
import * as haptics from '@/app/lib/haptics';
import { useInstantToggles } from '@/app/lib/useInstantToggles';

type ToggleKey =
  | 'event_reminders'
  | 'new_events'
  | 'weekly_digest'
  | 'rsvp_confirmations'
  | 'channel_push'
  | 'channel_email'
  | 'channel_in_app';

interface SettingsResponse {
  settings: Record<ToggleKey, boolean> & { reminder_lead_minutes: number };
  reminder_options?: number[];
}

/** Minutes -> the label the dropdown shows. */
function leadLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes before`;
  if (minutes < 1440) {
    const hours = minutes / 60;
    return `${hours} hour${hours === 1 ? '' : 's'} before`;
  }
  const days = minutes / 1440;
  return `${days} day${days === 1 ? '' : 's'} before`;
}

type Row =
  | { kind: 'toggle'; key: ToggleKey; label: string; hint?: string }
  /**
   * Appearance. Its own kind rather than a toggle because it has three states,
   * and its own storage rather than a settings key because it lives on the
   * device — see app/lib/themePreference.ts.
   */
  | { kind: 'theme'; label: string; hint?: string }
  /**
   * The system Liquid Glass tab bar vs the classic one. A device preference
   * like Appearance (app/lib/glassTabBarPreference.ts), not a settings key,
   * and only listed on devices that can show the glass bar — see
   * visibleSections.
   */
  | { kind: 'glassTabBar'; label: string; hint?: string }
  | { kind: 'lead'; label: string }
  /**
   * A read-only fact about the account. Not a link, and deliberately not
   * styled like one -- there is nothing to tap and a chevron would promise
   * otherwise.
   */
  | { kind: 'info'; label: string }
  /**
   * `href` marks a row that leaves the app for a web page. It changes what
   * assistive tech announces — role "link" plus a hint that a browser will
   * open — because VoiceOver/TalkBack users otherwise get "button" and are
   * surprised to land in Safari/Chrome. On web it also makes the row a real
   * `<a href>` (see webAnchorProps), without which a role-link row can't be
   * activated from the keyboard. Rows that navigate in-app or open a dialog
   * have no href and stay buttons.
   */
  | { kind: 'link'; label: string; onPressKey: string; href?: string }
  | { kind: 'danger'; label: string; onPressKey: string };

/** Spoken after an external row's label; see the `href` note on Row. */
const EXTERNAL_LINK_HINT = 'Opens in your web browser';

/**
 * System first, because it is the default and the one most people should stay
 * on. The accessibility labels spell out what each does — "System" alone tells
 * a screen-reader user nothing about appearance.
 */
const THEME_OPTIONS: {
  value: ThemePreference;
  label: string;
  accessibilityLabel: string;
}[] = [
  { value: 'system', label: 'System', accessibilityLabel: 'Match my phone’s appearance setting' },
  { value: 'light', label: 'Light', accessibilityLabel: 'Always use the light theme' },
  { value: 'dark', label: 'Dark', accessibilityLabel: 'Always use the dark theme' },
];

/**
 * Notification rows nothing acts on yet. They are stored and that is all: there
 * is no email delivery, no weekly digest, no RSVP confirmation, and
 * reminders always go out about two hours ahead. A switch that does nothing is
 * worse than no switch, so they stay hidden until the sender exists. Remove a
 * key from this list when it does; the row, storage and API are all still here.
 */
const NOT_BUILT_YET: ReadonlySet<ToggleKey | 'lead'> = new Set([
  'weekly_digest',
  'rsvp_confirmations',
  'lead',
  'channel_email',
  'channel_in_app',
]);

const isBuilt = (row: Row): boolean => {
  if (row.kind === 'toggle') return !NOT_BUILT_YET.has(row.key);
  if (row.kind === 'lead') return !NOT_BUILT_YET.has('lead');
  return true;
};

const SECTIONS: { title: string; rows: Row[] }[] = [
  {
    title: 'Preferences',
    rows: [
      {
        // The hint carries the words "light" and "dark" on purpose: this row
        // is searchable by its label and hint, and someone looking for the old
        // "Dark Mode" switch types "dark", not "appearance".
        kind: 'theme',
        label: 'Appearance',
        hint: 'Light, dark, or match your phone’s Display setting',
      },
      {
        // Right under Appearance: both are "how the app looks on this phone".
        // "bottom", "navigation" and "classic" are in the hint so a search finds
        // it without knowing the bar by its Apple name.
        kind: 'glassTabBar',
        label: 'Liquid Glass tab bar',
        hint: 'The floating iOS bottom navigation bar. Off uses the classic bar.',
      },
    ],
  },
  {
    title: 'Notifications',
    rows: [
      {
        kind: 'toggle',
        key: 'event_reminders',
        label: 'Event reminders',
        hint: 'When an event you saved is about to start',
      },
      {
        kind: 'toggle',
        key: 'new_events',
        label: 'New events',
        hint: 'From organizations you follow',
      },
      { kind: 'toggle', key: 'weekly_digest', label: 'Weekly digest' },
      { kind: 'toggle', key: 'rsvp_confirmations', label: 'RSVP confirmations' },
      { kind: 'lead', label: 'Reminder timing' },
      { kind: 'toggle', key: 'channel_push', label: 'Push' },
      { kind: 'toggle', key: 'channel_email', label: 'Email' },
      { kind: 'toggle', key: 'channel_in_app', label: 'In-App' },
    ],
  },
  {
    title: 'Support & About',
    rows: [
      { kind: 'link', label: 'Help Center & FAQ', onPressKey: 'help', href: SUPPORT_URL },
      { kind: 'link', label: 'Send Feedback', onPressKey: 'feedback' },
      { kind: 'link', label: 'Report a Bug', onPressKey: 'bug' },
      { kind: 'link', label: 'Contact Support', onPressKey: 'support' },
      /**
       * Was "Terms & Privacy" and went nowhere. App Store Review requires a
       * working privacy policy link inside the app, so this now opens the
       * hosted policy.
       */
      { kind: 'link', label: 'Privacy Policy', onPressKey: 'privacy', href: PRIVACY_POLICY_URL },
      { kind: 'link', label: 'Terms of Use', onPressKey: 'terms', href: TERMS_URL },
    ],
  },
  {
    title: 'Account',
    rows: [
      /**
       * Which account you are actually in.
       *
       * Above Log Out on purpose: those two rows answer the same question in
       * sequence -- "who am I signed in as" and "get me out of it" -- and
       * anyone who signed in twice on one phone needs the first before the
       * second is safe to press. It is also the address the delete flow will
       * ask you to type back, so seeing it here first is not a coincidence.
       */
      { kind: 'info', label: 'Email' },
      // Blocking has to be reversible (App Store Guideline 1.2): before this row
      // a block was permanent because nothing in the app ever called the unblock
      // route. Sits above Log Out so the account-safety rows stay together.
      { kind: 'link', label: 'Blocked accounts', onPressKey: 'blocked' },
      { kind: 'link', label: 'Log Out', onPressKey: 'logout' },
      { kind: 'danger', label: 'Delete Account', onPressKey: 'delete' },
    ],
  },
];

export default function SettingsPreferencesScreen() {
  const elevation = useElevation();
  const colors = useThemeColors();
  const router = useRouter();
  const { data: onboarding, reset } = useOnboarding();
  const token = onboarding.token || null;
  const queryClient = useQueryClient();
  const { preference, setPreference } = useAppTheme();
  // null only for the first tick while it is read; shown as ON (the default)
  // rather than flashing OFF.
  const liquidGlassTabBar = useLiquidGlassTabBarPreference() ?? true;

  const [search, setSearch] = useState('');
  const [manuallyOpen, setManuallyOpen] = useState<Record<string, boolean>>({
    Preferences: true,
  });
  const [showLeadPicker, setShowLeadPicker] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const query = useQuery({
    queryKey: settingsKeys.mine(),
    queryFn: () => api.get<SettingsResponse>('/settings', { token }),
    enabled: !!token,
  });

  const toggles = useInstantToggles();

  // What the OS allows. The Push switch is only honest if both this and the
  // stored setting say yes. Re-read on return from system settings.
  const [pushPermission, setPushPermission] = useState<PushPermission>('undetermined');
  useEffect(() => {
    const read = () => void getPushPermission().then(setPushPermission);
    read();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') read();
    });
    return () => sub.remove();
  }, []);

  const update = useMutation({
    mutationFn: (patch: Record<string, boolean | number>) =>
      api.patch<SettingsResponse>('/settings', { token, body: patch }),
    // OPTIMISTIC, and the switches are no longer disabled while it runs. They were
    // `disabled={update.isPending}`, which greyed EVERY switch on the screen for
    // the length of one request — so flipping one made its independent
    // neighbours dim and twitch, and the flipped switch itself waited for the
    // answer and then jumped. Now the cache takes the new value in the same
    // tick as the tap, nothing is disabled, and the server's reply is not
    // written back: a slow reply to an earlier tap would otherwise overwrite a
    // later flip with stale state. A failure refetches (below) to get back in
    // step.
    onMutate: async (patch) => {
      await queryClient.cancelQueries({ queryKey: settingsKeys.mine() });
      queryClient.setQueryData<SettingsResponse>(settingsKeys.mine(), (old) =>
        old ? { ...old, settings: { ...old.settings, ...patch } } : old,
      );
    },
    onError: (err) => {
      const body = err instanceof ApiError ? (err.body as Record<string, unknown> | null) : null;
      setError((body?.message as string) ?? (body?.error as string) ?? 'Could not save that.');
      queryClient.invalidateQueries({ queryKey: settingsKeys.mine() });
    },
    // Per-key, here and NOT in a per-call `mutate(…, { onSettled })`. TanStack
    // Query v5 runs per-call callbacks only for the LATEST mutate() of a hook,
    // so flipping switch A and then switch B before A's save returned never
    // cleared A — and if A's save failed, A kept showing the value the server
    // rejected. The hook-level callback runs for every save, with its own patch.
    onSettled: (_data, _err, patch) => {
      for (const key of Object.keys(patch)) toggles.clear(key);
    },
  });

  const values = query.data?.settings;
  const leadOptions = query.data?.reminder_options ?? [15, 30, 60, 120, 360, 720, 1440, 2880];

  // Filter rows by the search text, dropping sections that end up empty.
  const visibleSections = useMemo(() => {
    // The tab bar switch would do nothing on iOS < 26, Android or web (they
    // only have the classic bar), so it isn't offered there at all.
    const sections = SECTIONS.map((section) => ({
      ...section,
      rows: section.rows.filter(
        (row) =>
          isBuilt(row) &&
          (GLASS_TAB_BAR_SUPPORTED || row.kind !== 'glassTabBar') &&
          // No push on web, so no switch that would do nothing.
          (Platform.OS !== 'web' || !(row.kind === 'toggle' && row.key === 'channel_push')),
      ),
    }));
    const term = search.trim().toLowerCase();
    if (!term) return sections;
    return sections
      .map((section) => ({
        ...section,
        rows: section.rows.filter(
          (row) =>
            row.label.toLowerCase().includes(term) ||
            section.title.toLowerCase().includes(term) ||
            ('hint' in row && row.hint?.toLowerCase().includes(term)),
        ),
      }))
      .filter((section) => section.rows.length > 0);
  }, [search]);

  const isSearching = search.trim().length > 0;

  // No modal is open on this screen when one of these rows is tapped, so the
  // UIKit presentation race that useExternalLinkHandoff guards against can't
  // happen here and a direct open is safe. On web this resolves true without
  // opening anything: the row is an <a href> and the browser is already
  // following it.
  const openPage = (url: string) => {
    void openSitePage(url).then((opened) => {
      if (!opened) setError('Couldn’t open that page. Try again.');
    });
  };

  const handleLink = (key: string) => {
    setError(null);
    switch (key) {
      case 'feedback':
        router.push('/settings/feedback?kind=feedback');
        break;
      case 'bug':
        router.push('/settings/feedback?kind=bug');
        break;
      case 'support':
        router.push('/settings/feedback?kind=support');
        break;
      case 'blocked':
        router.push('/settings/blocked');
        break;
      case 'logout':
        setConfirmLogout(true);
        break;
      case 'delete':
        setConfirmDelete(true);
        break;
      case 'privacy':
        openPage(PRIVACY_POLICY_URL);
        break;
      case 'terms':
        openPage(TERMS_URL);
        break;
      case 'help':
        openPage(SUPPORT_URL);
        break;
    }
  };

  if (!token) {
    return (
      <SafeAreaView className="flex-1 items-center justify-center bg-lhlBackgroundColor">
        <Text className="font-['Roboto-Flex'] text-[14px] text-lhlSecondaryTextGrey">
          Sign in to change your settings.
        </Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
      <View className="flex-row items-center px-[20px] py-[12px]">
        {/* 44 box (app/lib/sizing.ts) for a bare 22pt arrow; the negative
            margins give back its extra size so the title doesn't move. */}
        <IconButton
          accessibilityLabel="Back"
          onPress={() => router.back()}
          align="start"
          className="-my-[11px] -mr-[22px]"
        >
          <ArrowLeftIcon width={22} height={22} color={colors.ink} />
        </IconButton>
        <View className="ml-[12px] flex-1 bg-lhlBackgroundColor">
          <Text
            accessibilityRole="header"
            className="font-['Roboto-Flex'] text-[20px] font-semibold text-lhlInk"
          >
            Settings
          </Text>
          <Text className="font-['Roboto-Flex'] text-[11px] text-lhlSecondaryTextGrey">
            Customize your experience and manage your account.
          </Text>
        </View>
      </View>

      <View className="px-[20px]">
        <TextInputField
          value={search}
          onChangeText={setSearch}
          placeholder="Search settings…"
          autoCapitalize="none"
          autoCorrect={false}
          borderRadius={8}
          clearable
          leftIcon={<LhlSearchIcon size={15} color={colors.inkSecondary} />}
        />
      </View>

      {query.isLoading ? (
        <View className="flex-1 items-center justify-center bg-lhlBackgroundColor">
          <ActivityIndicator color={colors.brand} />
        </View>
      ) : (
        <ScrollView
          className="mt-[14px] flex-1 px-[20px] bg-lhlBackgroundColor"
          contentContainerStyle={{ paddingBottom: 40 }}
          keyboardShouldPersistTaps="handled"
        >
          {error ? (
            <Text className="font-['Roboto-Flex'] mb-[10px] text-[12px] text-lhlDestructiveRed">
              {error}
            </Text>
          ) : null}

          {visibleSections.length === 0 ? (
            <Text className="font-['Roboto-Flex'] mt-[20px] text-center text-[13px] text-lhlSecondaryTextGrey">
              No settings match “{search.trim()}”.
            </Text>
          ) : null}

          {visibleSections.map((section) => {
            // While searching, force every surviving section open — the whole
            // point of the search is to reveal the matching row.
            const isAlwaysOpen = section.title === 'Account';
            const isOpen = isAlwaysOpen || isSearching || manuallyOpen[section.title];

            return (
              <View
                key={section.title}
                style={elevation.card}
                className="mb-[12px] overflow-hidden rounded-[12px] border border-lhlMutedBorder bg-lhlSurface"
              >
                <Pressable
                  accessibilityRole={isAlwaysOpen ? undefined : 'button'}
                  accessibilityState={isAlwaysOpen ? undefined : { expanded: !!isOpen }}
                  disabled={isAlwaysOpen}
                  onPress={() =>
                    setManuallyOpen((prev) => ({ ...prev, [section.title]: !prev[section.title] }))
                  }
                  // A tappable list row: min-h-row (app/lib/sizing.ts); the
                  // padding alone came to ~43.
                  className="min-h-row flex-row items-center justify-between px-[14px] py-[13px]"
                >
                  <Text className="font-['Roboto-Flex'] text-[14px] font-semibold text-lhlInk">
                    {section.title}
                  </Text>
                  {!isAlwaysOpen ? (
                    // Same fix as the reminder row below: the section chevron was
                    // a pair of Unicode glyphs, misaligned for the same reason.
                    // One icon rotated 180° also guarantees the open and closed
                    // states are the same shape, which ⌃ and ⌄ were not.
                    <LhlCaretDownIcon
                      color={colors.inkSecondary}
                      style={{ transform: [{ rotate: isOpen ? '180deg' : '0deg' }] }}
                    />
                  ) : null}
                </Pressable>

                {isOpen ? (
                  <View className="border-t border-lhlMutedBorder">
                    {section.rows.map((row, index) => {
                      if (row.kind === 'toggle') {
                        const isPush = row.key === 'channel_push' && pushAvailable;
                        const blocked = isPush && pushPermission === 'denied';
                        const stored = toggles.pending[row.key] ?? values?.[row.key] ?? false;
                        return (
                          <View
                            key={row.key}
                            className={`flex-row items-center justify-between px-[14px] py-[12px] ${
                              index > 0 ? 'border-t border-lhlSurfaceGrey' : ''
                            }`}
                          >
                            <View className="flex-1 pr-[12px]">
                              <Text className="font-['Roboto-Flex'] text-[13px] text-lhlInk">
                                {row.label}
                              </Text>
                              {row.hint ? (
                                <Text className="font-['Roboto-Flex'] mt-[1px] text-[11px] text-lhlSecondaryTextGrey">
                                  {row.hint}
                                </Text>
                              ) : null}
                              {blocked ? (
                                <Pressable
                                  accessibilityRole="link"
                                  onPress={() => void Linking.openSettings()}
                                >
                                  <Text className="font-['Roboto-Flex'] mt-[2px] text-[11px] font-semibold text-lhlAccent">
                                    Turn on in system settings
                                  </Text>
                                </Pressable>
                              ) : null}
                            </View>
                            <Switch
                              accessibilityLabel={row.label}
                              disabled={blocked}
                              value={stored && (!isPush || pushPermission === 'granted')}
                              onValueChange={async (next) => {
                                haptics.select();
                                setError(null);
                                // The one place the OS prompt comes from here.
                                if (isPush && next) {
                                  const permission = await requestPushPermission();
                                  setPushPermission(permission);
                                  if (permission !== 'granted') return;
                                }
                                toggles.set(row.key, next);
                                update.mutate({ [row.key]: next });
                                if (isPush && next && token) void registerForPush(token);
                              }}
                              trackColor={{ false: colors.border, true: colors.brand }}
                              thumbColor={colors.surface}
                            />
                          </View>
                        );
                      }

                      if (row.kind === 'glassTabBar') {
                        // Same layout as the notification toggles above, but
                        // never disabled: like Appearance it is stored on the
                        // device, so there is no request in flight to wait on.
                        // The tab layout re-renders off the same store and
                        // swaps bars immediately, no restart.
                        return (
                          <View
                            key="glassTabBar"
                            className={`flex-row items-center justify-between px-[14px] py-[12px] ${
                              index > 0 ? 'border-t border-lhlSurfaceGrey' : ''
                            }`}
                          >
                            <View className="flex-1 pr-[12px]">
                              <Text className="font-['Roboto-Flex'] text-[13px] text-lhlInk">
                                {row.label}
                              </Text>
                              {row.hint ? (
                                <Text className="font-['Roboto-Flex'] mt-[1px] text-[11px] text-lhlSecondaryTextGrey">
                                  {row.hint}
                                </Text>
                              ) : null}
                            </View>
                            <Switch
                              value={liquidGlassTabBar}
                              onValueChange={(next) => {
                                haptics.select();
                                setLiquidGlassTabBarPreference(next);
                              }}
                              accessibilityLabel="Liquid Glass tab bar"
                              trackColor={{ false: colors.border, true: colors.brand }}
                              thumbColor={colors.surface}
                            />
                          </View>
                        );
                      }

                      if (row.kind === 'theme') {
                        return (
                          <View
                            key="theme"
                            className={`px-[14px] py-[12px] ${
                              index > 0 ? 'border-t border-lhlSurfaceGrey' : ''
                            }`}
                          >
                            <Text className="font-['Roboto-Flex'] text-[13px] text-lhlInk">
                              {row.label}
                            </Text>
                            {row.hint ? (
                              <Text className="font-['Roboto-Flex'] mt-[1px] text-[11px] text-lhlSecondaryTextGrey">
                                {row.hint}
                              </Text>
                            ) : null}

                            {/* Applies on tap with nothing to save: the choice
                                is stored on the device, so there is no request
                                to fail and no pending state to disable. 44
                                tall with 15pt labels like every segmented
                                control (app/lib/sizing.ts); was ~31 / 12.5px.
                                The 2pt slop reaches the groove's edge. */}
                            <View
                              accessibilityRole="radiogroup"
                              className="mt-[10px] h-control flex-row rounded-[10px] bg-lhlSegmentTrack p-[2px]"
                            >
                              {THEME_OPTIONS.map((option) => {
                                const isActive = preference === option.value;
                                return (
                                  <Pressable
                                    key={option.value}
                                    onPress={() => setPreference(option.value)}
                                    accessibilityRole="radio"
                                    accessibilityState={{ selected: isActive }}
                                    accessibilityLabel={option.accessibilityLabel}
                                    style={isActive ? elevation.control : undefined}
                                    hitSlop={{ top: 2, bottom: 2 }}
                                    className={`flex-1 items-center justify-center rounded-[8px] ${
                                      isActive ? 'bg-lhlSurface' : ''
                                    }`}
                                  >
                                    <Text
                                      className={`font-['Roboto-Flex'] text-tab ${
                                        isActive
                                          ? 'font-semibold text-lhlInk'
                                          : 'text-lhlSecondaryTextGrey'
                                      }`}
                                    >
                                      {option.label}
                                    </Text>
                                  </Pressable>
                                );
                              })}
                            </View>
                          </View>
                        );
                      }

                      if (row.kind === 'info') {
                        return (
                          <View
                            key={row.label}
                            className={`flex-row items-center justify-between px-[14px] py-[13px] ${
                              index > 0 ? 'border-t border-lhlSurfaceGrey' : ''
                            }`}
                          >
                            <Text className="font-['Roboto-Flex'] text-[13px] text-lhlInk">
                              {row.label}
                            </Text>
                            <Text
                              // Shrinks and truncates from the LEFT. A long
                              // address should lose its start, not its domain
                              // -- "...@my.utexas.edu" still tells you which
                              // account this is, "mew4343@my.utex..." does not.
                              numberOfLines={1}
                              ellipsizeMode="head"
                              selectable
                              className="font-['Roboto-Flex'] ml-[12px] shrink text-right text-[13px] text-lhlSecondaryTextGrey"
                            >
                              {onboarding.email || '—'}
                            </Text>
                          </View>
                        );
                      }

                      if (row.kind === 'lead') {
                        return (
                          <Pressable
                            key="lead"
                            accessibilityRole="button"
                            onPress={() => setShowLeadPicker(true)}
                            // Tappable row: min-h-row and the 14pt label floor
                            // (app/lib/sizing.ts); was ~40 / 13px.
                            className={`min-h-row flex-row items-center justify-between px-[14px] py-[12px] ${
                              index > 0 ? 'border-t border-lhlSurfaceGrey' : ''
                            }`}
                          >
                            <Text className="font-['Roboto-Flex'] text-control text-lhlInk">
                              {row.label}
                            </Text>
                            {/* The caret is a laid-out icon, not a "⌄" typed
                                into the label. As text it sat on the label's
                                baseline at whatever metrics the fallback font
                                had — Roboto-Flex has no U+2304 — so it never
                                lined up with "15 minutes before", and being
                                inside the Text put it beyond the reach of the
                                row's items-center. */}
                            <View className="flex-row items-center gap-[6px]">
                              <Text className="font-['Roboto-Flex'] text-[12px] text-lhlSecondaryTextGrey">
                                {leadLabel(values?.reminder_lead_minutes ?? 1440)}
                              </Text>
                              <LhlCaretDownIcon color={colors.inkSecondary} />
                            </View>
                          </Pressable>
                        );
                      }

                      const href = row.kind === 'link' ? row.href : undefined;
                      return (
                        <Pressable
                          key={row.label}
                          accessibilityRole={href ? 'link' : 'button'}
                          accessibilityHint={href ? EXTERNAL_LINK_HINT : undefined}
                          {...(href ? webAnchorProps(href) : null)}
                          onPress={() => handleLink(row.onPressKey)}
                          // Tappable row: min-h-row and the 14pt label floor
                          // (app/lib/sizing.ts).
                          className={`min-h-row flex-row items-center justify-between px-[14px] py-[13px] ${
                            index > 0 ? 'border-t border-lhlSurfaceGrey' : ''
                          }`}
                        >
                          <Text
                            className={`font-['Roboto-Flex'] text-control ${
                              row.kind === 'danger' ? 'text-lhlDestructiveRed' : 'text-lhlInk'
                            }`}
                          >
                            {row.label}
                          </Text>
                          <Text className="font-['Roboto-Flex'] text-[15px] text-lhlSecondaryTextGrey">
                            ›
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : null}
              </View>
            );
          })}
        </ScrollView>
      )}

      {/* Reminder timing picker */}
      <ProfileModal
        visible={showLeadPicker}
        onDismiss={() => setShowLeadPicker(false)}
        title="Reminder timing"
        body="How long before an event should we remind you?"
        actions={
          <ModalAction
            label="Cancel"
            variant="outline"
            fullWidth
            onPress={() => setShowLeadPicker(false)}
          />
        }
      >
        <View className="w-full">
          {leadOptions.map((minutes) => {
            const isSelected = values?.reminder_lead_minutes === minutes;
            return (
              <Pressable
                key={minutes}
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected }}
                onPress={() => {
                  setError(null);
                  update.mutate({ reminder_lead_minutes: minutes });
                  setShowLeadPicker(false);
                }}
                // Compact option + slop to 44 (app/lib/sizing.ts); 8 apart so
                // the 4pt slops meet rather than overlap. Was ~30 / 12px.
                hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
                className={`mb-[8px] min-h-control-sm items-center justify-center rounded-full border ${
                  isSelected
                    ? 'border-lhlBurntOrange bg-lhlBurntOrange'
                    : 'border-lhlMutedBorder bg-lhlSurface'
                }`}
              >
                <Text
                  className={`font-['Roboto-Flex'] text-control font-medium ${
                    isSelected ? 'text-white' : 'text-lhlSecondaryTextGrey'
                  }`}
                >
                  {leadLabel(minutes)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </ProfileModal>

      {/* Log Out confirm. */}
      <ProfileModal
        visible={confirmLogout}
        onDismiss={() => setConfirmLogout(false)}
        title="Log out?"
        body="You'll need to sign in again to see your saved events."
        actions={
          <>
            <ModalAction label="Cancel" variant="outline" onPress={() => setConfirmLogout(false)} />
            <ModalAction
              label="Log out"
              variant="brand"
              onPress={() => {
                setConfirmLogout(false);
                // Started before the session is cleared, and not awaited: a
                // slow or offline server must not stop someone logging out.
                if (token) void unregisterPush(token);
                reset();
                queryClient.clear();
                // AuthGate (components/AuthGate.tsx) does the dismissAll +
                // replace('/') itself, reactively, the instant token clears.
                // This used to duplicate that navigation inline, and having
                // both fire produced a `POP_TO_TOP` warning: AuthGate's
                // effect ran a beat after this handler's own dismissAll had
                // already emptied the stack, so its dismissAll had nothing
                // left to pop. reset() is enough to trigger the redirect.
              }}
            />
          </>
        }
      />

      {/* Delete Account confirm (LOOP-131). Confirming only requests the
          emailed code — the delete itself happens on /settings/delete-account
          once that code is entered. */}
      <DeleteAccountModal
        visible={confirmDelete}
        email={onboarding.email}
        onClose={() => setConfirmDelete(false)}
        onConfirm={async () => {
          try {
            await api.post('/users/me/delete/request', { token });
          } catch (err) {
            // ApiError.message is the raw server code (RESEND_TOO_SOON);
            // the human sentence is in the body. Translate here so the modal
            // can stay a plain Error consumer, like InviteEditorModal.
            const body =
              err instanceof ApiError ? (err.body as Record<string, unknown> | null) : null;
            throw new Error(
              (body?.message as string) ??
                (err instanceof ApiError && err.isNetworkError
                  ? err.message
                  : 'Could not start that. Try again.'),
            );
          }
          setConfirmDelete(false);
          // push, not replace: backing out of the code screen should land on
          // Settings rather than dumping the user out of the app.
          router.push('/settings/delete-account');
        }}
      />
    </SafeAreaView>
  );
}
