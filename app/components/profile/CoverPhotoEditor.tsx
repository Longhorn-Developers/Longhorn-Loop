// The cover band at the top of Edit Profile, with the controls to change it.
//
// Saves at once, like the profile picture and linked socials (see the header of
// profile/edit.tsx): an upload can fail on its own terms, so it doesn't wait for
// the form's Save. "Remove" goes back to the plain band everyone starts with.

import { ApiError, api } from '@/app/lib/api';
import * as haptics from '@/app/lib/haptics';
import { appendImageFile } from '@/app/lib/imageForm';
import { user as userKeys } from '@/app/lib/queryKeys';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import { useThemeColors } from '@/app/lib/themeColors';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

function CoverPill({
  label,
  accessibilityLabel,
  disabled,
  onPress,
}: {
  label: string;
  accessibilityLabel: string;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => {
        haptics.tap();
        onPress();
      }}
      hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
      className="min-h-control-sm justify-center rounded-full border border-lhlInk bg-lhlSurface px-[14px]"
    >
      <Text className="font-roboto-medium text-control text-lhlInk">{label}</Text>
    </Pressable>
  );
}

export default function CoverPhotoEditor({
  photoUrl,
  token,
  children,
}: {
  photoUrl: string | null;
  token: string | null;
  /** The avatar block. Drawn across the band's bottom edge, as on the profile. */
  children: React.ReactNode;
}) {
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async (picked: ImagePicker.ImagePickerAsset | null) => {
      if (!picked) {
        return api.patch('/users/me/profile', { token, body: { cover_photo_url: null } });
      }
      const form = new FormData();
      await appendImageFile(form, 'cover', {
        uri: picked.uri,
        name: picked.fileName ?? null,
        mimeType: picked.mimeType ?? null,
      });
      return api.patchForm('/users/me/profile', form, { token });
    },
    onMutate: () => setError(null),
    // user.all: the profile tab and any cached public view draw the cover too.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: userKeys.all }),
    onError: (err) => {
      // INVALID_PHOTO carries readable copy ("Must be 5 MB or smaller").
      const message =
        err instanceof ApiError && err.body && typeof err.body === 'object'
          ? (err.body as { message?: string }).message
          : undefined;
      setError(message ?? 'Couldn’t save your cover photo. Try again.');
    },
  });

  const pick = async () => {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert(
        'Photo access needed',
        'Enable photo library access in Settings to upload a picture.',
      );
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      // Android's cropper takes the band's shape. iOS's only crops to a square,
      // which is wrong for a wide band, so there the middle of the photo is used.
      allowsEditing: Platform.OS === 'android',
      aspect: [12, 5],
      // Uncropped phone photos are large, and the server stops at 5 MB.
      quality: 0.6,
    });
    if (!result.canceled && result.assets[0]) save.mutate(result.assets[0]);
  };

  return (
    <View>
      <View className="h-[120px] overflow-hidden rounded-[12px] bg-lhlCover">
        {photoUrl ? (
          <Image
            accessible
            accessibilityRole="image"
            accessibilityLabel="Your cover photo"
            source={{ uri: photoUrl }}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
          />
        ) : null}
        <View className="absolute right-[10px] top-[10px] flex-row items-center gap-[8px]">
          {save.isPending ? <ActivityIndicator color={colors.ink} /> : null}
          {photoUrl ? (
            <CoverPill
              label="Remove"
              accessibilityLabel="Remove cover photo"
              disabled={save.isPending}
              onPress={() => save.mutate(null)}
            />
          ) : null}
          <CoverPill
            label={photoUrl ? 'Change cover' : 'Add cover'}
            accessibilityLabel={photoUrl ? 'Change cover photo' : 'Add cover photo'}
            disabled={save.isPending}
            onPress={() => void pick()}
          />
        </View>
      </View>
      <View className="mt-[-46px] items-center">{children}</View>
      {error ? (
        <Text
          accessibilityLiveRegion="polite"
          className="mt-[6px] text-center font-roboto text-[12px] text-lhlDestructiveRed"
        >
          {error}
        </Text>
      ) : null}
    </View>
  );
}
