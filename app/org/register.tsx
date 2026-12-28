// Organization registration — the whole flow (LOOP-141 + LOOP-185).
//
// Figma: "Organization Registration" frame, reviewed 2026-06-08.
//
// SCOPE. LOOP-185 built the *end* of the flow — the president-email step, its
// error state, the 4-digit code step, and the success screen — and left a note
// that the search/claim head was LOOP-141 and would arrive with an ?org=
// param. LOOP-141 is now here, and it did NOT arrive as a separate route.
//
// Screens 1-3 of the Figma frame are three states of ONE screen (empty, tags
// dropdown open, filled), and the president-email field is already on it. So
// the search + category + email steps are folded into the existing state
// machine as a single 'form' step rather than a second file that would have
// to hand three values across a navigation boundary. The ?org= / ?name= params
// still work as a deep link into a pre-selected org — see deepLinkedOrg's
// definition — so nothing that pointed here before is broken.
//
// Where people come from, and how each way ends (app/lib/registerOrg.ts):
//   - an org's own page  -> ?org=&name=&category=&picture=, so the org is already
//                           picked and only the email is left to type
//   - Create             -> ?from=create; success goes back to the event with the
//                           org selected
//   - Orgs, Settings     -> no params, search first
// Skipping always goes back to wherever they were. Every exit used to land on
// Settings, which made no sense from anywhere else.
//
// The states the two tickets name, and where they are below:
//   - inactive button   -> Send Email / Verify stay outline-styled and disabled
//                          until every field on the step is valid
//   - already claimed   -> a picked org whose claim_state isn't 'available'
//                          shows a notice and cannot be submitted (LOOP-141)
//   - nothing found     -> the "skip for now" panel, which is a real branch,
//                          not decoration: see the comment on it
//   - email mismatch    -> red field border + a panel explaining that the
//                          address comes from HornsLink, with a "Check
//                          HornsLink again" action (LOOP-243/244). Split into
//                          two cases: no contact email on file at all, vs one
//                          on file that doesn't match.
//   - success           -> "Thank you for verifying!" + verified-now copy +
//                          the next step (console, or an event). The org is
//                          verified on the spot (LOOP-242); there is no review
//                          queue behind this screen.
//
// Generic UT email verification is still LOOP-134 and still not wired here.

import IconButton from '@/app/components/buttons/IconButton';
import DropdownSelectField from '@/app/components/inputs/DropdownSelectField';
import OtpInput from '@/app/components/inputs/OtpInputField';
import TextInputField from '@/app/components/inputs/TextInputField';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { ApiError, api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { useOpenInTabs } from '@/app/lib/openInTabs';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import LhlSearchIcon from '@/assets/icons/LhlSearchIcon';
import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import {
  ORG_CATEGORIES,
  ORG_EMAIL_MISMATCH,
  ORG_EMAIL_NOT_ON_FILE,
  ORG_SEARCH_MIN_QUERY,
  isOrgCategory,
  type OrgClaimState,
} from '@/shared/orgRegistration';
import { isAllowedUTEmail } from '@/shared/utEmail';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { TextInputInstance } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as haptics from '@/app/lib/haptics';

type Step = 'form' | 'code' | 'success';

const CODE_LENGTH = 4;

/** How long the search field sits still before we ask the server. */
const SEARCH_DEBOUNCE_MS = 300;

/** One row of GET /orgs/search. */
interface OrgSearchResult {
  id: number;
  name: string;
  profile_picture: string | null;
  category: string | null;
  verified: boolean;
  claim_state: OrgClaimState;
  claimable: boolean;
}

interface OrgSearchResponse {
  query: string;
  organizations: OrgSearchResult[];
}

/**
 * Why a claimed org can't be claimed again, in the user's words.
 *
 * The server sends its own copy on the 409, but the button is disabled long
 * before anyone can submit, so this is what people actually read.
 */
const CLAIM_NOTICE: Record<Exclude<OrgClaimState, 'available'>, string> = {
  pending_review: 'This organization is already awaiting verification by our team.',
  claimed: 'This organization has already been claimed. Ask one of its admins to invite you.',
};

/**
 * Trailing-edge debounce.
 *
 * The search field is the first thing on the form and people type org names in
 * full, so keystroke-per-request would mean ~20 round trips and a results list
 * that reorders under the thumb. Local rather than in app/lib because nothing
 * else needs it yet.
 */
function useDebounced<T>(value: T, delayMs: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(id);
  }, [value, delayMs]);
  return settled;
}

/** Org avatar, falling back to the initial when there's no picture on file. */
function OrgAvatar({
  org,
  size,
}: {
  org: { name: string; profile_picture: string | null };
  size: number;
}) {
  if (org.profile_picture) {
    return (
      <Image
        accessible={false}
        importantForAccessibility="no"
        source={{ uri: org.profile_picture }}
        style={{ width: size, height: size, borderRadius: size / 2 }}
      />
    );
  }
  return (
    <View
      className="items-center justify-center rounded-full bg-lhlSurfaceGrey"
      style={{ width: size, height: size }}
    >
      <Text
        className="font-['Roboto-Flex'] font-semibold text-lhlAccent"
        style={{ fontSize: Math.round(size * 0.45) }}
      >
        {org.name.trim().charAt(0).toUpperCase()}
      </Text>
    </View>
  );
}

export default function OrgRegisterScreen() {
  const elevation = useElevation();
  const colors = useThemeColors();
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{
    org?: string;
    name?: string;
    category?: string;
    picture?: string;
    from?: string;
  }>();
  const fromCreate = params.from === 'create';
  const openInTabs = useOpenInTabs();
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;

  const [step, setStep] = useState<Step>('form');

  // --- form step state ----------------------------------------------------
  //
  // Deep-link entry (?org=&name=...). We only have what the caller passed, so claim state is unknown and assumed claimable; the 409 from
  // /register/verify-president is the backstop. Searching for it here to learn
  // its real state would trade a guaranteed request for a rare one.
  //
  // Only ever consumed by the useState initializers below, so it is read once
  // at mount and re-deriving it on later renders can't stomp on what the user
  // has since picked.
  const deepLinkedOrg: OrgSearchResult | null =
    params.org && Number.isFinite(Number(params.org))
      ? {
          id: Number(params.org),
          name: params.name ?? 'your organization',
          profile_picture: params.picture ?? null,
          category: isOrgCategory(params.category) ? params.category : null,
          verified: false,
          claim_state: 'available',
          claimable: true,
        }
      : null;

  const [query, setQuery] = useState('');
  const [selectedOrg, setSelectedOrg] = useState<OrgSearchResult | null>(deepLinkedOrg);
  const [category, setCategory] = useState(deepLinkedOrg?.category ?? '');
  const [categoryOpen, setCategoryOpen] = useState(false);
  const [email, setEmail] = useState('');

  // --- code step state ----------------------------------------------------
  // OtpInput is the existing 2FA component (app/(auth)/AccountVerification).
  // It owns digit entry, autofill and backspace (LOOP-280) and hands back the
  // whole char array, so all this screen keeps is the state.
  const [code, setCode] = useState<string[]>(Array(CODE_LENGTH).fill(''));
  const codeInput = useRef<TextInputInstance>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // --- refetch state (LOOP-244) -------------------------------------------
  //
  // Which of the two email failures we are looking at, held separately from
  // `error` because the message text is not something to branch UI on. null
  // means "no email failure", which is not the same as "no error" — a 409 on
  // an org someone else just claimed sets `error` and leaves this null, and
  // must not sprout a Retry button, because there is nothing on HornsLink the
  // claimant could change to fix it.
  const [emailFailure, setEmailFailure] = useState<
    typeof ORG_EMAIL_NOT_ON_FILE | typeof ORG_EMAIL_MISMATCH | null
  >(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState<string | null>(null);
  // "I can't open that inbox": the same panel, before a failed attempt.
  const [helpOpen, setHelpOpen] = useState(false);

  const codeValue = code.join('');

  const debouncedQuery = useDebounced(query.trim(), SEARCH_DEBOUNCE_MS);
  const searchEnabled = !!token && !selectedOrg && debouncedQuery.length >= ORG_SEARCH_MIN_QUERY;

  const search = useQuery({
    queryKey: orgKeys.search(debouncedQuery),
    queryFn: () =>
      api.get<OrgSearchResponse>(`/orgs/search?q=${encodeURIComponent(debouncedQuery)}`, { token }),
    enabled: searchEnabled,
  });

  const results = search.data?.organizations ?? [];
  // Only a settled, non-empty search counts as "we looked and found nothing" —
  // otherwise the empty panel flashes between keystrokes.
  const showNoResults = searchEnabled && search.isSuccess && results.length === 0;

  // Build steps 4 + 5: the primary action stays secondary/outline and disabled
  // until its field is valid, then turns burnt orange. A blank field must
  // never be submittable.
  // LOOP-255: shared allow-list, so this can't drift from the Worker.
  const isEmailValid = isAllowedUTEmail(email);
  const isCodeValid = codeValue.length === CODE_LENGTH && !code.some((d) => d === '');
  const isFormValid = !!selectedOrg && selectedOrg.claimable && !!category && isEmailValid;

  const handleCodeChange = (next: string[]) => {
    setCode(next);
    setError(null);
  };

  const orgName = selectedOrg?.name ?? 'your organization';

  const describeError = (err: unknown, fallback: string) => {
    const body = err instanceof ApiError ? (err.body as Record<string, unknown> | null) : null;
    return (body?.message as string) ?? fallback;
  };

  /**
   * The machine-readable `error` field, as opposed to the prose in `message`.
   *
   * Branching on the message text would break the moment someone edits copy,
   * and the two email failures now render structurally different UI — one
   * grows a Retry button — so the distinction has to come off the code.
   */
  const errorCodeOf = (err: unknown): string | null => {
    const body = err instanceof ApiError ? (err.body as Record<string, unknown> | null) : null;
    return typeof body?.error === 'string' ? body.error : null;
  };

  const pickOrg = (org: OrgSearchResult) => {
    setSelectedOrg(org);
    setError(null);
    // An org that already carries a category prefills it — the claimant is
    // confirming what we know rather than retyping it. One without clears it, so
    // the previous pick's category isn't sent for this org.
    setCategory(isOrgCategory(org.category) ? org.category : '');
  };

  // "Change": back to the search, with everything said about the old org gone.
  const changeOrg = () => {
    setSelectedOrg(null);
    setCategory('');
    setCategoryOpen(false);
    setError(null);
    setEmailFailure(null);
    setRefreshNote(null);
    setHelpOpen(false);
  };

  // "Skip for now" — the acceptance criteria's escape hatch. Less load-bearing
  // than it was: before LOOP-241, `organizations` was only populated as a side
  // effect of event ingestion, so an org that had never posted an event simply
  // could not be found here. The directory scrape means most orgs are now
  // present, and this is the exit for the ones that genuinely aren't — no
  // HornsLink page, or one created since the last sync. It goes
  // back to wherever they came from; /settings only when a deep link opened this
  // screen with nothing underneath.
  const skipForNow = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/settings');
  };

  const sendEmail = async () => {
    if (!isFormValid || isSubmitting || !selectedOrg) return;
    setIsSubmitting(true);
    setError(null);
    setEmailFailure(null);
    setRefreshNote(null);
    try {
      await api.post('/orgs/register/verify-president', {
        token,
        body: { org_id: selectedOrg.id, email: email.trim() },
      });
      setStep('code');
    } catch (err) {
      // LOOP-244. Three shapes arrive here and only two of them are fixable by
      // the claimant on HornsLink:
      //   NOT_ON_FILE — we hold no contact email for this org
      //   MISMATCH    — we hold one and it isn't theirs (often a stale officer)
      //   409         — someone else claimed the org between the search and
      //                 this tap. Nothing to retry; it carries its own message.
      // Only the first two get the Retry affordance.
      const code = errorCodeOf(err);
      if (code === ORG_EMAIL_NOT_ON_FILE || code === ORG_EMAIL_MISMATCH) setEmailFailure(code);
      setError(describeError(err, 'We couldn’t verify that email. Check it and try again.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  // Re-read this org's contact email from HornsLink right now, instead of
  // waiting for the nightly directory sweep. The whole point of the two error
  // states above is that the claimant can go fix HornsLink and come straight
  // back, so this has to be reachable from the error itself.
  const refreshOrg = async () => {
    if (!selectedOrg || isRefreshing) return;
    setIsRefreshing(true);
    setRefreshNote(null);
    try {
      const res = await api.post<{ found: boolean; changed: boolean; reason: string | null }>(
        `/orgs/${selectedOrg.id}/refresh`,
        { token },
      );
      if (res.found) {
        // Clear the error rather than declaring success: we know HornsLink now
        // lists an address, not that it is the one they typed. Sending the
        // code is still the thing that decides.
        setError(null);
        setEmailFailure(null);
        setRefreshNote('Found a contact email on HornsLink. Enter it above and send the code.');
      } else if (res.reason === 'NO_SLUG') {
        setRefreshNote(
          'We don’t have a HornsLink page on file for this organization yet. It’ll be picked up in the next sync.',
        );
      } else {
        setRefreshNote(
          'Still no contact email on this organization’s HornsLink page. Add one under Contact Info, then try again.',
        );
      }
    } catch (err) {
      setRefreshNote(describeError(err, 'Couldn’t reach HornsLink just now. Try again shortly.'));
    } finally {
      setIsRefreshing(false);
    }
  };

  const verifyCode = async () => {
    if (!isCodeValid || isSubmitting || !selectedOrg) return;
    setIsSubmitting(true);
    setError(null);
    try {
      await api.post('/orgs/register/confirm', {
        token,
        // The category rides along here rather than with the email above: it
        // is only persisted once the code proves who is asking.
        body: { org_id: selectedOrg.id, code: codeValue, category: category || undefined },
      });
      // Everything about orgs, not just mine(): the org's page still offers to be
      // claimed, and cached searches still list it as claimable.
      queryClient.invalidateQueries({ queryKey: orgKeys.all });
      haptics.success();
      setStep('success');
    } catch (err) {
      haptics.error();
      setError(describeError(err, 'That code isn’t right. Check it and try again.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  // Create picks the org up from the param (usePostAsParam in (tabs)/create.tsx).
  const postAsHref = `/(tabs)/create?postAs=${selectedOrg?.id}`;

  // --- Success (build step 1) ---------------------------------------------
  if (step === 'success') {
    return (
      <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
        {/* Copy at the top, Exit at the bottom — the frame's layout, and the
            same footer position the Send Email / Verify steps use, so the
            primary button doesn't jump up the screen on the last step. */}
        <View className="flex-1 items-center px-[36px] pt-[60px]">
          <View className="h-[72px] w-[72px] items-center justify-center rounded-full bg-lhlSurfaceGrey">
            <Text className="text-[30px] text-lhlAccent">✓</Text>
          </View>

          <Text
            accessibilityRole="header"
            className="font-['Roboto-Flex'] mt-[20px] text-center text-[22px] font-semibold text-lhlInk"
          >
            Thank you for verifying!
          </Text>

          <Text className="font-['Roboto-Flex'] mt-[10px] text-center text-[13px] leading-[19px] text-lhlSecondaryTextGrey">
            {orgName} is verified and you’re now an admin. You can post events and manage the
            organization from the Orgs tab.
          </Text>
        </View>

        {/* Each of these dismisses the whole registration flow (openInTabs) rather
            than stepping back into the code screen, which is already spent. */}
        <View className="gap-[10px] px-[20px] pb-[16px] pt-[10px]">
          <Pressable
            accessibilityRole="button"
            onPress={() => openInTabs(fromCreate ? postAsHref : `/org/${selectedOrg?.id}`)}
            className="min-h-[50px] items-center justify-center rounded-[10px] bg-lhlBurntOrange"
          >
            <Text className="font-['Roboto-Flex'] text-[16px] font-semibold text-white">
              {fromCreate ? 'Back to my event' : 'Open console'}
            </Text>
          </Pressable>
          {fromCreate ? null : (
            <Pressable
              accessibilityRole="button"
              onPress={() => openInTabs(postAsHref)}
              className="min-h-[50px] items-center justify-center rounded-[10px] border border-lhlMutedBorder bg-lhlSurface"
            >
              <Text className="font-['Roboto-Flex'] text-[16px] font-semibold text-lhlInk">
                Post first event
              </Text>
            </Pressable>
          )}
        </View>
      </SafeAreaView>
    );
  }

  // --- Form + code steps ---------------------------------------------------
  const isFormStep = step === 'form';
  const showHelp = !!emailFailure || helpOpen;
  const canSubmit = isFormStep ? isFormValid : isCodeValid;
  const claimNotice =
    selectedOrg && !selectedOrg.claimable && selectedOrg.claim_state !== 'available'
      ? CLAIM_NOTICE[selectedOrg.claim_state]
      : null;

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
      <KeyboardAvoidingView
        className="flex-1 bg-lhlBackgroundColor"
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View className="flex-row items-center px-[20px] py-[12px]">
          {/* A 44pt box (IconButton, app/lib/sizing.ts) round the 22pt arrow,
              which was the whole target with no slop. The negative margins
              pull the box into the row's padding (still inside the row, so
              Android routes the touch) and leave the arrow, the title and the
              row height where they were. */}
          <IconButton
            accessibilityLabel="Back"
            className="-my-[11px] -ml-[11px]"
            onPress={() => {
              if (!isFormStep) {
                setStep('form');
                setError(null);
                setCode(Array(CODE_LENGTH).fill(''));
                return;
              }
              router.back();
            }}
          >
            <ArrowLeftIcon width={22} height={22} color={colors.ink} />
          </IconButton>
          <Text
            accessibilityRole="header"
            className="font-['Roboto-Flex'] text-[18px] font-semibold text-lhlInk"
          >
            {isFormStep ? 'Register an organization' : 'Verify Organization'}
          </Text>
        </View>

        <ScrollView
          className="flex-1 px-[20px] bg-lhlBackgroundColor"
          contentContainerStyle={{ paddingBottom: 40 }}
          keyboardShouldPersistTaps="handled"
        >
          {isFormStep ? (
            <>
              {/* --- Find your organization (Figma screen 1) --- */}
              {/* A picked org is a row with "Change", not text left in the search
                  field, so coming from an org's page never looks like a search
                  still to be done. */}
              {selectedOrg ? (
                <View className="mt-[10px]">
                  <Text className="font-roboto-semibold text-[16px] text-lhlInk">
                    Your organization
                  </Text>
                  <View className="mt-[6px] min-h-[56px] flex-row items-center gap-[10px] rounded-[8px] border border-lhlBorderColor bg-lhlSurface px-[12px]">
                    <OrgAvatar org={selectedOrg} size={32} />
                    <Text
                      numberOfLines={2}
                      className="font-roboto-medium flex-1 text-[14px] text-lhlInk"
                    >
                      {selectedOrg.name}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Change organization"
                      onPress={changeOrg}
                      className="min-h-tap min-w-tap items-center justify-center"
                    >
                      <Text className="font-roboto-semibold text-control text-lhlAccent">
                        Change
                      </Text>
                    </Pressable>
                  </View>
                </View>
              ) : (
                <View className="mt-[10px]">
                  <TextInputField
                    label="Find your organization"
                    placeholder="Search org name..."
                    value={query}
                    onChangeText={setQuery}
                    autoCapitalize="none"
                    autoCorrect={false}
                    clearable
                    borderRadius={8}
                    leftIcon={<LhlSearchIcon size={14} color={colors.inkSecondary} />}
                  />
                </View>
              )}

              {search.isFetching && searchEnabled ? (
                <View className="mt-[10px] flex-row items-center gap-[8px]">
                  <ActivityIndicator size="small" color={colors.brand} />
                  <Text className="font-['Roboto-Flex'] text-[12px] text-lhlSecondaryTextGrey">
                    Searching organizations…
                  </Text>
                </View>
              ) : null}

              {!selectedOrg && results.length > 0 ? (
                <View
                  className="mt-[8px] overflow-hidden rounded-[8px] border border-lhlBorderColor bg-lhlSurface"
                  style={elevation.card}
                >
                  {results.map((org, index) => (
                    <Pressable
                      key={org.id}
                      accessibilityRole="button"
                      accessibilityLabel={org.name}
                      onPress={() => pickOrg(org)}
                      className={`flex-row items-center gap-[10px] px-[12px] py-[10px] ${
                        index === results.length - 1 ? '' : 'border-b border-lhlDivider'
                      }`}
                    >
                      <OrgAvatar org={org} size={28} />
                      <Text
                        numberOfLines={1}
                        className="font-['Roboto-Flex'] flex-1 text-[14px] text-lhlInk"
                      >
                        {org.name}
                      </Text>
                      {/* Flag the dead ends in the list itself, so nobody
                          picks one and then reads why they can't continue. */}
                      {org.claimable ? null : (
                        <Text className="font-['Roboto-Flex'] text-[11px] text-lhlSecondaryTextGrey">
                          {org.claim_state === 'pending_review' ? 'Pending review' : 'Claimed'}
                        </Text>
                      )}
                    </Pressable>
                  ))}
                </View>
              ) : null}

              {showNoResults ? (
                <View
                  className="mt-[8px] rounded-[8px] border border-lhlBorderColor bg-lhlSurface px-[12px] py-[12px]"
                  style={elevation.card}
                >
                  <Text className="font-['Roboto-Flex'] text-[13px] font-semibold text-lhlInk">
                    No organizations match “{debouncedQuery}”.
                  </Text>
                  <Text className="font-['Roboto-Flex'] mt-[6px] text-[12px] leading-[18px] text-lhlSecondaryTextGrey">
                    We list organizations from HornsLink. If yours has a HornsLink page and isn’t
                    here yet, it’ll appear after the next sync — you can skip for now and come back.
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Skip for now"
                    onPress={skipForNow}
                    // A 44pt text button (app/lib/sizing.ts), 14pt label, was a
                    // bare 13pt line. -mt-[3px]: mt-[10px] less the band's ~13
                    // above the label, so the label doesn't move.
                    className="-mt-[3px] min-h-tap justify-center self-start"
                  >
                    <Text className="font-['Roboto-Flex'] text-control font-semibold text-lhlAccent">
                      Skip for now
                    </Text>
                  </Pressable>
                </View>
              ) : null}

              {claimNotice ? (
                <View className="mt-[10px] rounded-[8px] bg-lhlDestructiveSoft px-[12px] py-[10px]">
                  <Text className="font-['Roboto-Flex'] text-[12px] leading-[18px] text-lhlDestructiveRed">
                    {claimNotice}
                  </Text>
                </View>
              ) : null}

              {selectedOrg?.claimable ? (
                <>
                  {/* --- What best describes this organization? (screen 2) --- */}
                  <View className="mt-[18px]">
                    <DropdownSelectField
                      label="What best describes this organization?"
                      placeholder="Enter tags..."
                      options={[...ORG_CATEGORIES]}
                      selectedValue={category}
                      onSelect={setCategory}
                      isOpen={categoryOpen}
                      onToggle={() => setCategoryOpen((open) => !open)}
                      borderRadius={8}
                    />
                  </View>

                  {/* --- President's email (LOOP-185's step, now on this screen) --- */}
                  {/* The label reddens along with the field on an error, which is
                  what the frame's error state draws. Colour is not carrying
                  the message on its own — the field border moves too and the
                  reason is spelled out underneath — so this is emphasis, not
                  the only signal. */}
                  <Text
                    className={`font-roboto-semibold mt-[18px] text-[16px] ${
                      error ? 'text-lhlDestructiveRed' : 'text-lhlInk'
                    }`}
                  >
                    Enter the &quot;@my.utexas.edu&quot; email for the primary contact listed on
                    HornsLink
                  </Text>
                  <Text className="font-['Roboto-Flex'] mt-[4px] text-[12px] leading-[18px] text-lhlSecondaryTextGrey">
                    We send a code there, so you need to be able to open that inbox.
                  </Text>

                  <TextInput
                    value={email}
                    onChangeText={(text) => {
                      setEmail(text);
                      if (error) setError(null);
                    }}
                    placeholder="president@utexas.edu"
                    // inkMuted, not colors.placeholder: that token is the #D9D9D9
                    // avatar fill (~1.4:1 on white), unreadable as placeholder text.
                    placeholderTextColor={colors.inkMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="email-address"
                    accessibilityLabel="President's email"
                    className="font-['Roboto-Flex'] mt-[10px] rounded-[8px] border bg-lhlSurface px-[12px] py-[12px] text-[14px] text-lhlInk"
                    // Build step 3: red border on mismatch, and the form stays
                    // editable so the user can correct and resubmit.
                    style={{ borderColor: error ? colors.destructive : colors.border }}
                  />

                  {error ? (
                    <Text className="font-['Roboto-Flex'] mt-[6px] text-[12px] text-lhlDestructiveRed">
                      {error}
                    </Text>
                  ) : null}

                  {/* LOOP-244. Both email failures are fixed in the same place —
                  the org's HornsLink Contact Info — so the panel says where to
                  go and then offers to re-read it immediately, rather than
                  leaving the claimant to guess that a nightly sync exists. */}
                  {/* Also open on request, so someone who already knows they can't
                  read that inbox doesn't have to fail first to learn the fix. */}
                  {emailFailure ? null : (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: helpOpen }}
                      onPress={() => setHelpOpen((open) => !open)}
                      className="min-h-tap justify-center self-start"
                    >
                      <Text className="font-roboto-semibold text-control text-lhlAccent">
                        I can’t open that inbox
                      </Text>
                    </Pressable>
                  )}

                  {showHelp ? (
                    <View
                      className="rounded-[8px] border border-lhlBorderColor bg-lhlSurface px-[12px] py-[12px]"
                      style={elevation.card}
                    >
                      <Text className="font-['Roboto-Flex'] text-[12px] leading-[18px] text-lhlSecondaryTextGrey">
                        {!emailFailure
                          ? 'Ask whoever can open it to send you the code. Or put your own email under Contact Info on your organization’s HornsLink page, then check again.'
                          : emailFailure === ORG_EMAIL_NOT_ON_FILE
                            ? 'We read this from your organization’s HornsLink page, and there’s no contact email listed there yet. Add one under Contact Info on HornsLink, then check again.'
                            : 'We check against the contact email on your organization’s HornsLink page. If that’s out of date — a past officer, say — update it on HornsLink and check again.'}
                      </Text>

                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Check HornsLink again"
                        accessibilityState={{ disabled: isRefreshing }}
                        disabled={isRefreshing}
                        onPress={refreshOrg}
                        // Same 44pt text button as "Skip for now" above.
                        className="-mt-[3px] min-h-tap justify-center self-start"
                      >
                        {isRefreshing ? (
                          <ActivityIndicator color={colors.accent} />
                        ) : (
                          <Text className="font-['Roboto-Flex'] text-control font-semibold text-lhlAccent">
                            Check HornsLink again
                          </Text>
                        )}
                      </Pressable>

                      {refreshNote ? (
                        <Text className="font-['Roboto-Flex'] mt-[8px] text-[12px] leading-[18px] text-lhlInk">
                          {refreshNote}
                        </Text>
                      ) : null}
                    </View>
                  ) : null}

                  {/* A successful re-read clears `emailFailure`, so the note it
                  leaves behind ("try sending the code again") would vanish
                  with the panel. Render it on its own out here too. */}
                  {!showHelp && refreshNote ? (
                    <Text className="font-['Roboto-Flex'] mt-[10px] text-[12px] leading-[18px] text-lhlInk">
                      {refreshNote}
                    </Text>
                  ) : null}
                </>
              ) : null}
            </>
          ) : (
            <>
              <Text className="font-['Roboto-Flex'] mt-[10px] text-[15px] font-semibold text-lhlInk">
                Enter the 4 digit verification code below
              </Text>
              <Text className="font-['Roboto-Flex'] mt-[6px] text-[12px] leading-[18px] text-lhlSecondaryTextGrey">
                Sent to {email.trim()}.
              </Text>

              <View className="mt-[18px]">
                <OtpInput
                  code={code}
                  error={!!error}
                  inputRef={codeInput}
                  onChangeCode={handleCodeChange}
                />
              </View>

              {error ? (
                <Text className="font-['Roboto-Flex'] mt-[10px] text-[12px] text-lhlDestructiveRed">
                  {error}
                </Text>
              ) : null}
            </>
          )}
        </ScrollView>

        {/* --- Footer CTA ---
            Pinned to the bottom of the screen, outside the ScrollView, which
            is where all seven frames draw it. It used to sit inline after the
            last field, and on the code step — four boxes and two lines of copy
            — that left Verify floating in the middle of a mostly empty screen
            with dead space under it.

            Outside the scroll area it also stays put while the form scrolls,
            so the primary action never scrolls out of reach on a small screen
            with the keyboard up. It is inside the KeyboardAvoidingView, so it
            rides above the keyboard rather than behind it. */}
        <View className="px-[20px] pb-[16px] pt-[10px]">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isFormStep ? 'Send Email' : 'Verify'}
            accessibilityState={{ disabled: !canSubmit || isSubmitting }}
            disabled={!canSubmit || isSubmitting}
            onPress={isFormStep ? sendEmail : verifyCode}
            className={`min-h-[50px] items-center justify-center rounded-[10px] border ${
              canSubmit
                ? 'border-lhlBurntOrange bg-lhlBurntOrange'
                : 'border-lhlMutedBorder bg-lhlSurface opacity-60'
            }`}
          >
            {isSubmitting ? (
              <ActivityIndicator color={canSubmit ? '#FFFFFF' : colors.inkSecondary} />
            ) : (
              <Text
                className={`font-['Roboto-Flex'] text-[16px] font-semibold ${
                  canSubmit ? 'text-white' : 'text-lhlSecondaryTextGrey'
                }`}
              >
                {isFormStep ? 'Send Email' : 'Verify'}
              </Text>
            )}
          </Pressable>

          {/* The same escape hatch as the no-results panel, always reachable:
              someone who knows their org has never posted shouldn't have to
              search for it first to find out they can leave. */}
          {isFormStep ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Skip for now"
              onPress={skipForNow}
              // 44pt band (app/lib/sizing.ts), 14pt label; mt-[14px] -> 4
              // gives back the band's ~13 above a one-line label.
              className="mt-[4px] min-h-tap items-center justify-center"
            >
              <Text className="font-['Roboto-Flex'] text-center text-control text-lhlSecondaryTextGrey">
                I don’t have a registered organization yet —{' '}
                <Text className="font-['Roboto-Flex'] font-semibold text-lhlAccent">
                  skip for now
                </Text>
              </Text>
            </Pressable>
          ) : null}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
