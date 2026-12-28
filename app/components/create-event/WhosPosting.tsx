import * as haptics from '@/app/lib/haptics';
import CreateStepHeader from '@/app/components/create-event/CreateStepHeader';
import { FieldError, RequiredMark } from '@/app/components/create-event/RequiredField';
import CheckIcon from '@/assets/images/check-selected.svg';
import ChevronRightIcon from '@/assets/images/chevron-right.svg';
import PosterOrgIcon from '@/assets/images/poster-org.svg';
import PosterPersonalIcon from '@/assets/images/poster-personal.svg';
import { useCreateEvent } from '@/app/context/CreateEventContext';
import type { CreateEventPoster } from '@/app/context/CreateEventContext';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { api } from '@/app/lib/api';
import { type Elevation, useElevation } from '@/app/lib/elevation';
import { org as orgKeys, user as userKeys } from '@/app/lib/queryKeys';
import { useOpenRegisterOrg } from '@/app/lib/registerOrg';
import type { ThemeColors } from '@/app/lib/themeColors';
import { useThemeColors, withAlpha } from '@/app/lib/themeColors';
import { useQuery } from '@tanstack/react-query';
import React, { useState, useMemo } from 'react';
import {
  ActivityIndicator,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SvgProps } from 'react-native-svg';

type PosterOption = CreateEventPoster & {
  Icon: React.FC<SvgProps>;
  iconSize: { width: number; height: number };
};

// /users/me gives the personal account; /orgs/mine gives every org the user
// belongs to, each with their role. Both admin and editor can post, so every
// org the endpoint returns is a valid poster. A user in no orgs sees only the
// personal option.
interface MeResponse {
  user: { first_name: string; last_name: string };
}
interface MyOrg {
  id: number;
  name: string;
  role: 'admin' | 'editor';
}
interface MyOrgsResponse {
  organizations: MyOrg[];
}

const roleLabel = (role: MyOrg['role']) => (role === 'admin' ? 'Admin' : 'Editor');

export default function WhosPosting() {
  const elevation = useElevation();
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors, elevation), [colors, elevation]);
  const { data, update, goNext } = useCreateEvent();
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;
  const selectedId = data.poster?.id ?? null;

  const meQuery = useQuery({
    queryKey: userKeys.me(),
    queryFn: () => api.get<MeResponse>('/users/me', { token }),
    enabled: !!token,
  });

  const orgsQuery = useQuery({
    queryKey: orgKeys.mine(),
    queryFn: () => api.get<MyOrgsResponse>('/orgs/mine', { token }),
    enabled: !!token,
  });

  // Build the poster list from the two queries. Personal account first (using
  // the onboarding name as a fallback before /users/me resolves), then orgs.
  const posters = useMemo<PosterOption[]>(() => {
    const meName =
      [meQuery.data?.user.first_name, meQuery.data?.user.last_name].filter(Boolean).join(' ') ||
      [onboarding.firstName, onboarding.lastName].filter(Boolean).join(' ') ||
      'Personal Account';

    const personal: PosterOption = {
      kind: 'personal',
      id: 'me',
      name: meName,
      role: 'Personal Account',
      Icon: PosterPersonalIcon,
      iconSize: { width: 24, height: 24 },
    };

    const orgs: PosterOption[] = (orgsQuery.data?.organizations ?? []).map((o) => ({
      kind: 'org',
      id: String(o.id),
      name: o.name,
      role: roleLabel(o.role),
      Icon: PosterOrgIcon,
      iconSize: { width: 20, height: 20 },
    }));

    return [personal, ...orgs];
  }, [meQuery.data, orgsQuery.data, onboarding.firstName, onboarding.lastName]);

  // Only once the list has loaded, so it never flashes up for an officer.
  const runsNoOrg = orgsQuery.data?.organizations.length === 0;
  const openRegister = useOpenRegisterOrg();

  const canContinue = selectedId !== null;
  const isLoading = meQuery.isLoading || orgsQuery.isLoading;

  /**
   * Set by a Continue press, never by selecting. Marking the step red before
   * anyone has tried to leave it is scolding them for not having started.
   */
  const [attempted, setAttempted] = useState(false);

  const onContinue = () => {
    if (!canContinue) {
      setAttempted(true);
      return;
    }
    goNext();
  };

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <CreateStepHeader
          title="Who’s Posting?"
          subtitle={
            <>
              Your event will be attributed to the profile or organization that you select.
              <RequiredMark />
            </>
          }
        />

        <FieldError show={attempted && !canContinue} message="Choose who is posting this event." />

        {isLoading && (
          <View style={styles.loading}>
            <ActivityIndicator color={colors.brand} />
          </View>
        )}

        <View style={styles.posterList}>
          {posters.map((poster) => {
            const isSelected = poster.id === selectedId;
            const { Icon, iconSize } = poster;
            const posterForContext: CreateEventPoster = {
              kind: poster.kind,
              id: poster.id,
              name: poster.name,
              role: poster.role,
            };
            return (
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected }}
                key={poster.id}
                activeOpacity={0.85}
                onPress={() => {
                  haptics.select();
                  update({ poster: posterForContext });
                }}
                style={[styles.posterCard, isSelected && styles.posterCardSelected]}
              >
                <View style={[styles.avatar, isSelected && styles.avatarSelected]}>
                  <Icon
                    width={iconSize.width}
                    height={iconSize.height}
                    color={isSelected ? colors.accent : colors.ink}
                  />
                </View>
                <View style={styles.posterText}>
                  <Text style={styles.posterName}>{poster.name}</Text>
                  <Text style={styles.posterRole}>
                    {poster.kind === 'personal' ? (
                      poster.role
                    ) : (
                      <>
                        Org <Text style={styles.posterRoleBold}>·</Text> {poster.role}
                      </>
                    )}
                  </Text>
                </View>
                {/* Figma "Check" is a 24 x 24 instance; the glyph is centred in
                    that box so the row keeps its 10pt right inset either way. */}
                <View style={styles.checkSlot}>
                  {isSelected && <CheckIcon width={19} height={14} color={colors.accent} />}
                </View>
              </TouchableOpacity>
            );
          })}

          {/* A way in, not a choice: dashed, with a chevron where the others have
              a check. The form comes back here with the new org selected
              (create.tsx's postAs), and backing out leaves the event as it was. */}
          {runsNoOrg ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Post as an organization. Register the org you run"
              activeOpacity={0.85}
              onPress={() => {
                haptics.tap();
                openRegister({ from: 'create' });
              }}
              style={styles.registerCard}
            >
              <View style={styles.avatar}>
                <PosterOrgIcon width={20} height={20} color={colors.ink} />
              </View>
              <View style={styles.posterText}>
                <Text style={styles.posterName}>Post as an organization</Text>
                <Text style={styles.posterRole}>Register the org you run</Text>
              </View>
              <View style={styles.checkSlot}>
                <ChevronRightIcon width={18} height={18} color={colors.inkSecondary} />
              </View>
            </TouchableOpacity>
          ) : null}
        </View>

        <TouchableOpacity
          accessibilityRole="button"
          onPress={() => {
            haptics.tap();
            onContinue();
          }}
          activeOpacity={0.85}
          // NOT disabled: a disabled button cannot explain itself.
          accessibilityState={{ disabled: !canContinue }}
          style={[styles.continueButton, canContinue && styles.continueButtonEnabled]}
        >
          <Text style={[styles.continueText, canContinue && styles.continueTextEnabled]}>
            Continue
          </Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const makeStyles = (c: ThemeColors, elevation: Elevation) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: c.background,
    },
    scroll: {
      paddingHorizontal: 20,
      paddingTop: 8,
      paddingBottom: 40,
    },
    loading: {
      paddingVertical: 12,
    },
    // LOOP-397, Figma "Create · 1 Who is posting": the list starts 36 under
    // the subtitle block (Frame 575 at y=291, Frame 574 ends at 255), rows are
    // 65 tall and 20 apart (85 - 65), and Continue sits 20 under the last row.
    posterList: {
      marginTop: 36,
      gap: 20,
      marginBottom: 20,
    },
    // Row geometry: the content frame is inset 10 from the card, the 38 x 36
    // avatar a further 5 in (so 15 from the edge), the name 20 right of the
    // avatar (x=63), and the check box 10 from the right edge.
    posterCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 20,
      minHeight: 65,
      paddingLeft: 15,
      paddingRight: 10,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
      ...elevation.card,
    },
    // posterCard's geometry, without its fill and shadow.
    registerCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 20,
      minHeight: 65,
      paddingLeft: 15,
      paddingRight: 10,
      borderRadius: 10,
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: c.border,
    },
    posterCardSelected: {
      borderColor: c.brand,
      backgroundColor: c.brandSoft,
    },
    avatar: {
      width: 38,
      height: 36,
      borderRadius: 10,
      backgroundColor: c.surfaceMuted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    avatarSelected: {
      backgroundColor: withAlpha(c.brand, 0.35),
    },
    // Name and role are each a 19pt line in the Figma ("Todd Jenkins" at
    // y=0, "Personal Account" at y=19), no gap between.
    posterText: {
      flex: 1,
    },
    posterName: {
      fontSize: 16,
      lineHeight: 19,
      fontWeight: '600',
      color: c.ink,
    },
    posterRole: {
      fontSize: 12,
      lineHeight: 19,
      color: c.ink,
    },
    checkSlot: {
      width: 24,
      height: 24,
      alignItems: 'center',
      justifyContent: 'center',
    },
    posterRoleBold: {
      fontWeight: '700',
    },
    // Figma "Continue Button States": 362 x 45.
    continueButton: {
      height: 45,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    continueButtonEnabled: {
      backgroundColor: c.brand,
      borderColor: c.brand,
    },
    continueText: {
      fontSize: 16,
      fontWeight: '600',
      color: c.ink,
    },
    continueTextEnabled: {
      color: '#FFFFFF',
    },
  });
