// Request Points, step 2 (LOOP-380; server LOOP-373).
//
// Figma: "Member · Request Event Points" 10463:40039. Cancel + title, 12, the
// 63pt event card (36pt calendar tile, title / "Sat, Nov 15 · Category",
// "30 pts" pill), 24, the reason field (16pt label 6 over a 58pt input), 24,
// Photo evidence (label, 6, 100pt tiles 8 apart -- the photo, then "Add
// photo" -- and a 14pt note 6 below), 24, the light-orange summary ("You are
// Silver · 185 pts" / "65 pts to Gold. This request would add 30."), 24,
// the 45pt Submit request.
//
// Calls that are not obvious from the markup:
//
// 1. ONE PHOTO. The frame draws a strip of tiles; the server stores one
//    photo per request (org_point_requests.photo_key), so picking again
//    replaces it. A photo is required only for photo-proof categories (the
//    LOOP-359 default); a missed check-in may add one but needn't, and the
//    note under the tiles says which applies.
//
// 2. MULTIPART only when there is a photo; otherwise JSON, which the route
//    accepts too, so a reason-only missed check-in does not build a form.
//
// 3. After submitting, land on Your points (dismissTo), where the request
//    now shows "In review"; Cancel pops this screen and Select a point.

import { ConsoleButton, ConsoleCancelHeader, Pill } from '@/app/components/org/console/ConsoleUi';
import { describeError } from '@/app/components/org/console/OrgOfficersSection';
import { nextTierLine } from '@/app/components/org/points/PointsStatusCard';
import {
  shortEventDate,
  type MyPointsResponse,
  type PointRequestableResponse,
} from '@/app/components/org/points/pointsTypes';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { ApiError, api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import { appendImageFile } from '@/app/lib/imageForm';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import CalendarIcon from '@/assets/images/calendar.svg';
import ImagePlusIcon from '@/assets/images/image-plus.svg';
import { MAX_POINT_REQUEST_REASON } from '@/shared/orgPoints';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const ERRORS: Record<string, string> = {
  POINTS_DISABLED: 'This org turned its points program off.',
  ALREADY_REQUESTED: 'You’ve already requested points for this event.',
  NOT_REQUESTABLE: 'This event can’t be requested any more.',
};

interface Photo {
  uri: string;
  name: string | null;
  mimeType: string | null;
}

export default function RequestPointsScreen() {
  const elevation = useElevation();
  const colors = useThemeColors();
  const tabBarOverlap = useTabBarOverlap();
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ id: string; eventId: string }>();
  const orgId = Number(params.id);
  const eventId = Number(params.eventId);
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;
  const enabled = !!token && Number.isFinite(orgId);

  const [reason, setReason] = useState('');
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [error, setError] = useState<string | null>(null);

  const requestable = useQuery({
    queryKey: orgKeys.pointRequestable(orgId),
    queryFn: () =>
      api.get<PointRequestableResponse>(`/orgs/${orgId}/me/point-requestable`, { token }),
    enabled,
  });
  const me = useQuery({
    queryKey: orgKeys.myPoints(orgId),
    queryFn: () => api.get<MyPointsResponse>(`/orgs/${orgId}/me/points`, { token }),
    enabled,
  });

  const item = requestable.data?.events.find((r) => r.event.id === eventId);
  const photoRequired = !!item?.photo_required;
  const canSubmit = !!item && (!photoRequired || !!photo);

  const pickPhoto = async () => {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert('Photo access needed', 'Enable photo library access in Settings to add a photo.');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      quality: 0.85,
    });
    if (result.canceled) return;
    const asset = result.assets[0];
    if (asset?.uri) {
      setPhoto({ uri: asset.uri, name: asset.fileName ?? null, mimeType: asset.mimeType ?? null });
    }
  };

  const submit = useMutation({
    mutationFn: async () => {
      const text = reason.trim();
      // Note 2.
      if (!photo) {
        return api.post(`/orgs/${orgId}/point-requests`, {
          token,
          body: { event_id: eventId, ...(text ? { reason: text } : {}) },
        });
      }
      const form = new FormData();
      form.append('event_id', String(eventId));
      if (text) form.append('reason', text);
      await appendImageFile(form, 'photo', photo);
      return api.postForm(`/orgs/${orgId}/point-requests`, form, { token });
    },
    onMutate: () => setError(null),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: orgKeys.pointRequestable(orgId) });
      // Note 3.
      router.dismissTo(`/org/${orgId}/points`);
    },
    onError: (err) => {
      const body = err instanceof ApiError ? (err.body as Record<string, unknown> | null) : null;
      const fields = body?.fields as Record<string, string> | undefined;
      const code = body?.error as string | undefined;
      setError(
        fields
          ? Object.values(fields)[0]
          : ((code && ERRORS[code]) ?? describeError(err, 'Could not send your request.')),
      );
    },
  });

  const data = me.data;

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
      <ScrollView
        className="flex-1"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          gap: 24,
          paddingHorizontal: 20,
          paddingTop: 16,
          // Clear of the floating tab bar: this screen is pushed inside a tab now.
          paddingBottom: 40 + tabBarOverlap,
        }}
      >
        <View className="gap-[12px]">
          <ConsoleCancelHeader title="Request Points" onCancel={() => router.dismiss(2)} />
          {item ? (
            <View
              className="h-[63px] flex-row items-center gap-[12px] rounded-[12px] border border-lhlBorderSoft bg-lhlSurface px-[12px]"
              style={elevation.card}
            >
              <View className="h-[36px] w-[36px] items-center justify-center rounded-[8px] bg-lhlBrandTint">
                <CalendarIcon width={16} height={16} color={colors.accent} />
              </View>
              <View className="flex-1 gap-[2px]">
                <Text numberOfLines={1} className="font-roboto-semibold text-[16px] text-lhlInk">
                  {item.event.title}
                </Text>
                <Text
                  numberOfLines={1}
                  className="font-roboto text-[14px] text-lhlSecondaryTextGrey"
                >
                  {[shortEventDate(item.event.start_datetime), item.category.name]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              </View>
              <Pill label={`${item.category.points} pts`} tone="tint" />
            </View>
          ) : null}
        </View>

        {requestable.isLoading ? (
          <ActivityIndicator color={colors.brand} />
        ) : !item ? (
          <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
            {ERRORS.NOT_REQUESTABLE}
          </Text>
        ) : (
          <>
            <View className="gap-[6px]">
              <Text className="font-roboto-semibold text-[16px] text-lhlSecondaryTextGrey">
                Why should this earn points?
              </Text>
              <TextInput
                value={reason}
                onChangeText={setReason}
                placeholder={
                  item.kind === 'missed_checkin'
                    ? 'I was there but didn’t scan the door code.'
                    : 'What did you do?'
                }
                placeholderTextColor={colors.inkSecondary}
                multiline
                maxLength={MAX_POINT_REQUEST_REASON}
                textAlignVertical="top"
                accessibilityLabel="Why should this earn points?"
                className="font-roboto min-h-[58px] rounded-[8px] border border-lhlBorderSoft bg-lhlSurface p-[12px] text-[14px] leading-[16px] text-lhlInk"
              />
            </View>

            {/* Note 1. */}
            <View className="gap-[6px]">
              <Text className="font-roboto-semibold text-[16px] text-lhlSecondaryTextGrey">
                Photo evidence
              </Text>
              <View className="flex-row gap-[8px]">
                {photo ? (
                  <Image
                    source={{ uri: photo.uri }}
                    contentFit="cover"
                    accessibilityLabel="Selected photo"
                    style={{ width: 100, height: 100, borderRadius: 8 }}
                  />
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={photo ? 'Replace photo' : 'Add photo'}
                  onPress={() => void pickPhoto()}
                  className="min-h-[100px] w-[100px] items-center justify-center gap-[4px] rounded-[8px] border border-lhlBorderSoft bg-lhlSurface"
                >
                  <ImagePlusIcon width={24} height={24} color={colors.accent} />
                  <Text className="font-roboto text-[14px] text-lhlAccent">
                    {photo ? 'Replace' : 'Add photo'}
                  </Text>
                </Pressable>
              </View>
              <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
                {photoRequired
                  ? 'A photo is required. Officers review requests within a few days.'
                  : 'A photo is optional. Officers review requests within a few days.'}
              </Text>
            </View>

            {data?.enabled ? (
              <View className="gap-[2px] rounded-[12px] bg-lhlBrandTint p-[12px]">
                <Text className="font-roboto-semibold text-[16px] text-lhlAccent">
                  You are {data.tier ? `${data.tier.name} · ` : ''}
                  {data.points} pts
                </Text>
                <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
                  {nextTierLine(data)}. This request would add {item.category.points}.
                </Text>
              </View>
            ) : null}

            <View className="gap-[8px]">
              {error ? (
                <Text className="font-roboto text-center text-[14px] text-lhlDestructiveRed">
                  {error}
                </Text>
              ) : null}
              <View className="flex-row">
                <ConsoleButton
                  label={submit.isPending ? 'Sending…' : 'Submit request'}
                  variant="primary"
                  size="large"
                  disabled={!canSubmit || submit.isPending}
                  onPress={() => submit.mutate()}
                />
              </View>
            </View>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
