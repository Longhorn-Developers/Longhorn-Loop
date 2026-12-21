// Edit Profile Picture (LOOP-253) — the post-onboarding twin of "Add a Profile
// Picture" (app/(onboarding)/Avatar.tsx), reached from Edit Profile's "Edit
// photo". Same layout and the same three choices: upload a photo, customize a
// Bevo, or remove the current picture.
//
// It differs from the onboarding screen in one way that matters: onboarding
// only STAGES a choice for OnboardingComplete to submit, whereas this screen
// saves straight to the server on "Save Changes" (PATCH /users/me/profile),
// because there is no later step to hand it to. Edit Profile's own Save never
// touches the picture, so a picture change can't disturb the bio or majors.
//
// Exactly one change is pending at a time — the preview circle can only show
// one thing. Picking a photo drops a pending Bevo or removal, and vice versa.
//
// What each save writes:
//   - photo   → multipart upload; the server stores it in R2 and sets
//               profile_photo_url. The saved Bevo is kept underneath it.
//   - Bevo    → avatar_config, and clears profile_photo_url, since a photo
//               outranks a Bevo on display and would otherwise hide it.
//   - remove  → clears the photo, the Bevo and the legacy preset, so the user
//               is left with no picture at all — whatever they had, photo or
//               Bevo, is gone.

import PrimaryButton from '@/app/components/buttons/PrimaryButton';
import FlowLayout from '@/app/components/layouts/FlowLayout';
import BevoAvatar from '@/app/components/avatar/BevoAvatar';
import BevoAvatarBadge from '@/app/components/avatar/BevoAvatarBadge';
import { AvatarDisplay, hasAvatar } from '@/app/components/profile/AvatarDisplay';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { ApiError, api } from '@/app/lib/api';
import { appendImageFile } from '@/app/lib/imageForm';
import { user as userKeys } from '@/app/lib/queryKeys';
import { useElevation } from '@/app/lib/elevation';
import { useThemeColors } from '@/app/lib/themeColors';
import { DEFAULT_AVATAR_CONFIG, type AvatarConfig } from '@/shared/avatar';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as ImagePicker from 'expo-image-picker';
import { useRouter } from 'expo-router';
import { CaretRightIcon, ImageIcon, TrashIcon, UploadSimpleIcon } from 'phosphor-react-native';
import React, { useEffect, useRef, useState } from 'react';
import {
  ActionSheetIOS,
  ActivityIndicator,
  Alert,
  Image,
  Platform,
  Pressable,
  Text,
  View,
} from 'react-native';

interface PickedPhoto {
  uri: string;
  name: string | null;
  mimeType: string | null;
}

interface MeResponse {
  user: {
    avatar: number | null;
    avatar_config: AvatarConfig | null;
    profile_photo_url: string | null;
  };
}

// The pending change, if any. `null` means the preview shows what is saved.
type Pending =
  | { kind: 'photo'; photo: PickedPhoto }
  | { kind: 'bevo'; config: AvatarConfig }
  | { kind: 'remove' }
  | null;

// Same fixed Bevo-world tan as the onboarding screen and AvatarDisplay.
const BEVO_PREVIEW_BG = '#F2E0BA'; // theme-exempt: fixed Bevo-world preview background

const PREVIEW_SIZE = 160;

/** Copied from Avatar.tsx so the two screens stay row-for-row identical. */
function OptionRow({
  icon,
  title,
  subtitle,
  onPress,
  bareIcon = false,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  onPress: () => void;
  bareIcon?: boolean;
}) {
  const elevation = useElevation();
  const colors = useThemeColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      onPress={onPress}
      style={elevation.card}
      className="flex-row items-center gap-[12px] rounded-[12px] border border-lhlMutedBorder bg-lhlSurface px-[14px] py-[12px]"
    >
      {bareIcon ? (
        icon
      ) : (
        <View className="h-[40px] w-[40px] items-center justify-center overflow-hidden rounded-[10px] bg-lhlPlaceholderGrey">
          {icon}
        </View>
      )}
      <View className="flex-1">
        <Text className="font-['Roboto-Flex'] text-[15px] font-semibold text-lhlInk">{title}</Text>
        <Text className="font-['Roboto-Flex'] mt-[2px] text-[12px] text-lhlSecondaryTextGrey">
          {subtitle}
        </Text>
      </View>
      <CaretRightIcon size={18} color={colors.ink} />
    </Pressable>
  );
}

export default function EditProfilePicture() {
  const colors = useThemeColors();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: onboarding, update } = useOnboarding();
  const token = onboarding.token || null;

  const meQuery = useQuery({
    queryKey: userKeys.me(),
    queryFn: () => api.get<MeResponse>('/users/me', { token }),
    enabled: !!token,
  });
  const saved = meQuery.data?.user;

  const [pending, setPending] = useState<Pending>(null);
  const [error, setError] = useState<string | null>(null);

  // Customize Bevo hands its result back through OnboardingContext's
  // pendingBevoConfig (expo-router has no return values — see the header of
  // customize-bevo.tsx). A Bevo arriving there becomes the pending change, and
  // is cleared at once so the context stays a one-shot mailbox.
  //
  // Whatever was ALREADY in the mailbox when this screen opened is someone
  // else's leftover (an abandoned onboarding pick), not a choice made here, so
  // it is remembered and ignored rather than shown as a change nobody made.
  const returnedBevo = onboarding.pendingBevoConfig;
  const leftoverBevo = useRef(returnedBevo);
  useEffect(() => {
    if (!returnedBevo || returnedBevo === leftoverBevo.current) return;
    setPending({ kind: 'bevo', config: returnedBevo });
    setError(null);
    update({ pendingBevoConfig: null });
  }, [returnedBevo, update]);

  const save = useMutation({
    mutationFn: async (change: NonNullable<Pending>) => {
      if (change.kind === 'photo') {
        const form = new FormData();
        await appendImageFile(form, 'photo', change.photo);
        return api.patchForm('/users/me/profile', form, { token });
      }
      if (change.kind === 'bevo') {
        return api.patch('/users/me/profile', {
          token,
          body: { avatar_config: change.config, profile_photo_url: null },
        });
      }
      return api.patch('/users/me/profile', {
        token,
        body: { avatar_config: null, profile_photo_url: null, avatar: null },
      });
    },
    // user.all, not just user.me: the profile tab, its cover header and any
    // cached public view of this user all draw the avatar, and the header has
    // to update without a reload (the ticket's step 6).
    onSuccess: () => queryClient.invalidateQueries({ queryKey: userKeys.all }),
  });

  const pickPhoto = async (source: 'camera' | 'library') => {
    const permission =
      source === 'camera'
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert(
        source === 'camera' ? 'Camera access needed' : 'Photo access needed',
        source === 'camera'
          ? 'Enable camera access in Settings to take a picture.'
          : 'Enable photo library access in Settings to upload a picture.',
      );
      return;
    }
    // allowsEditing + a 1:1 aspect is the crop step from the design: the
    // system cropper, square, so what's saved is what the circle shows.
    const options: ImagePicker.ImagePickerOptions = {
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.85,
    };
    const result =
      source === 'camera'
        ? await ImagePicker.launchCameraAsync(options)
        : await ImagePicker.launchImageLibraryAsync(options);
    if (result.canceled) return;
    const asset = result.assets[0];
    if (asset?.uri) {
      setPending({
        kind: 'photo',
        photo: { uri: asset.uri, name: asset.fileName ?? null, mimeType: asset.mimeType ?? null },
      });
      setError(null);
    }
  };

  const onUploadPress = () => {
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          title: 'Change photo',
          options: ['Take Photo', 'Select from Photo Library', 'Cancel'],
          cancelButtonIndex: 2,
        },
        (index) => {
          if (index === 0) void pickPhoto('camera');
          if (index === 1) void pickPhoto('library');
        },
      );
      return;
    }
    Alert.alert('Change photo', undefined, [
      { text: 'Take Photo', onPress: () => void pickPhoto('camera') },
      { text: 'Select from Photo Library', onPress: () => void pickPhoto('library') },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  const onCustomizeBevoPress = () => {
    // The customizer opens on `pendingBevoConfig ?? avatarConfig`. After
    // onboarding, avatarConfig is just the context default, so point it at
    // the Bevo being edited — the pending one, else the saved one — or every
    // visit would start from a plain orange Bevo and lose the user's hat.
    const startFrom =
      pending?.kind === 'bevo' ? pending.config : (saved?.avatar_config ?? DEFAULT_AVATAR_CONFIG);
    // pendingBevoConfig is cleared for the same reason: it wins over
    // avatarConfig in the customizer, and a leftover would open it on that.
    update({ avatarConfig: startFrom, pendingBevoConfig: null });
    router.push('/profile/customize-bevo');
  };

  const handleSave = async () => {
    if (!pending) return;
    setError(null);
    try {
      await save.mutateAsync(pending);
      router.back();
    } catch (err) {
      // The Worker's INVALID_PHOTO carries readable copy ("Must be 5 MB or
      // smaller"); anything else is a connection problem worth retrying.
      const message =
        err instanceof ApiError && err.body && typeof err.body === 'object'
          ? ((err.body as Record<string, unknown>).message as string | undefined)
          : undefined;
      setError(message ?? 'Couldn’t save your picture. Try again.');
    }
  };

  const hasSavedPicture = saved ? hasAvatar(saved) : false;
  // Remove is offered for whatever the circle is showing — a saved picture, or
  // a pending photo/Bevo — but not once removal is already the pending change.
  const canRemove = pending?.kind !== 'remove' && (hasSavedPicture || pending !== null);

  const renderPreview = () => {
    if (pending?.kind === 'photo') {
      return (
        <Image
          accessible
          accessibilityRole="image"
          accessibilityLabel="Profile photo preview"
          source={{ uri: pending.photo.uri }}
          style={{ width: '100%', height: '100%' }}
          resizeMode="cover"
        />
      );
    }
    if (pending?.kind === 'bevo') {
      return (
        <View
          className="h-full w-full items-center justify-center"
          style={{ backgroundColor: BEVO_PREVIEW_BG }} // theme-exempt: fixed Bevo-world preview background
        >
          <BevoAvatar config={pending.config} crop="head" size={PREVIEW_SIZE} />
        </View>
      );
    }
    if (pending === null && saved && hasSavedPicture) {
      return <AvatarDisplay user={saved} size={PREVIEW_SIZE} />;
    }
    return (
      <View className="h-full w-full items-center justify-center bg-lhlPlaceholderGrey">
        <ImageIcon size={40} color={colors.ink} />
      </View>
    );
  };

  const caption =
    pending?.kind === 'remove'
      ? 'Your picture will be removed. Save to confirm.'
      : pending
        ? 'Looks good! Save to use this as your profile picture.'
        : hasSavedPicture
          ? 'This is how others will see you.'
          : 'Add a profile picture and make your profile your own. It will be visible to other Longhorn Loop users.';

  return (
    <FlowLayout
      title="Edit Profile Picture"
      onBackPress={() => router.back()}
      footer={
        pending ? (
          <View className="mb-[42px] mt-[16px] flex-row gap-[12px]">
            <View className="flex-1">
              <PrimaryButton
                label="Cancel"
                onPress={() => {
                  setPending(null);
                  setError(null);
                }}
              />
            </View>
            <View className="flex-1">
              <PrimaryButton
                label="Save Changes"
                isFilled
                onPress={save.isPending ? undefined : handleSave}
                isLoading={save.isPending}
                loadingLabel="Saving..."
              />
            </View>
          </View>
        ) : null
      }
    >
      {meQuery.isPending ? (
        <View className="mt-[60px] items-center">
          <ActivityIndicator color={colors.brand} />
        </View>
      ) : (
        <>
          <View className="mt-[24px] items-center">
            <View
              className="items-center justify-center overflow-hidden rounded-full"
              style={{ width: PREVIEW_SIZE, height: PREVIEW_SIZE }}
            >
              {renderPreview()}
            </View>

            <Text className="font-['Roboto-Flex'] mt-[16px] px-[24px] text-center text-[13px] text-lhlSecondaryTextGrey">
              {caption}
            </Text>
            {error ? (
              <Text className="font-['Roboto-Flex'] mt-[8px] px-[24px] text-center text-[12px] text-lhlDestructiveRed">
                {error}
              </Text>
            ) : null}
          </View>

          <View className="mt-[24px] gap-[10px]">
            <OptionRow
              icon={<UploadSimpleIcon size={20} color={colors.ink} />}
              title="Upload a Photo"
              subtitle="Use a picture from your camera roll"
              onPress={onUploadPress}
            />
            <OptionRow
              icon={<BevoAvatarBadge size={40} />}
              bareIcon
              title="Customize Bevo Avatar"
              subtitle="Choose a skin and accessorize your Bevo avatar!"
              onPress={onCustomizeBevoPress}
            />
          </View>

          {canRemove ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Remove current picture"
              onPress={() => {
                setPending({ kind: 'remove' });
                setError(null);
              }}
              // A 44-tall target with the 14pt label floor (app/lib/sizing.ts);
              // it was a bare 13px line. The margin absorbs half the new height.
              className="mt-[5px] min-h-tap flex-row items-center justify-center gap-[6px]"
            >
              <TrashIcon size={14} color={colors.destructive} />
              <Text
                className="font-['Roboto-Flex'] text-control font-medium"
                style={{ color: colors.destructive }}
              >
                Remove current picture
              </Text>
            </Pressable>
          ) : null}
        </>
      )}
    </FlowLayout>
  );
}
