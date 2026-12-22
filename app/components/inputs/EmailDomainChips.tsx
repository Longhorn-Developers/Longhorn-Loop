import * as haptics from '@/app/lib/haptics';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import { applyUTEmailDomain, suggestUTEmailDomains } from '@/shared/utEmail';
import React from 'react';
import { InputAccessoryView, Platform, Pressable, ScrollView, Text, View } from 'react-native';

/*
 * UT email domain chips (LOOP-400) — ChatGPT's "@gmail.com  @outlook.com"
 * row on its login field, with @utexas.edu, @my.utexas.edu and
 * @eid.utexas.edu.
 *
 * WHERE IT SITS. On iOS it's an InputAccessoryView, the native slot directly
 * on top of the keyboard (what ChatGPT uses), so it stays glued to the
 * keyboard whatever the screen's layout. The field opts in by passing
 * `inputAccessoryViewID={EMAIL_DOMAIN_ACCESSORY_ID}`. Android has no such
 * slot, so the same row renders inline right under the field while it's
 * focused — still one tap, still in view above the keyboard.
 *
 * WHAT IT SHOWS comes from suggestUTEmailDomains (shared/utEmail.ts): nothing
 * until a name is typed, all three while only the name is there, filtered by
 * what follows "@", and gone once a full UT domain is typed. The accessory
 * renders an empty, zero-height row when there's nothing to offer, rather
 * than being removed: iOS reads inputAccessoryViewID only when the field
 * gains focus, so unmounting it mid-edit couldn't bring it back.
 *
 * LOOK, matching our format rather than ChatGPT's grey keycaps: pill chips,
 * 36 tall (the compact chip, app/lib/sizing.ts, with its slop to 44 -- the
 * row's 8pt padding leaves room for it), 14 side padding, 8 apart, on the page
 * surface with a divider border, Roboto Medium 14 ink. Tokens only, so dark
 * mode follows.
 */

export const EMAIL_DOMAIN_ACCESSORY_ID = 'ut-email-domain-chips';

type Props = {
  value: string;
  onChange: (next: string) => void;
  /** Android's inline row shows only while the field is focused. */
  focused: boolean;
};

function ChipRow({ value, onChange }: Pick<Props, 'value' | 'onChange'>) {
  const domains = suggestUTEmailDomains(value);
  if (domains.length === 0) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always"
      contentContainerStyle={{ columnGap: 8, paddingHorizontal: 20, paddingVertical: 8 }}
    >
      {domains.map((domain) => (
        <Pressable
          key={domain}
          accessibilityRole="button"
          accessibilityLabel={`Use @${domain}`}
          onPress={() => {
            haptics.select();
            onChange(applyUTEmailDomain(value, domain));
          }}
          hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
          className="h-control-sm items-center justify-center rounded-full border border-lhlDivider bg-lhlSurface px-[14px] active:bg-lhlSurfaceGrey"
        >
          <Text className="font-roboto-medium text-control text-lhlInk">@{domain}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

export default function EmailDomainChips({ value, onChange, focused }: Props) {
  if (Platform.OS === 'ios') {
    return (
      <InputAccessoryView nativeID={EMAIL_DOMAIN_ACCESSORY_ID}>
        <View className="bg-lhlBackgroundColor">
          <ChipRow value={value} onChange={onChange} />
        </View>
      </InputAccessoryView>
    );
  }
  if (!focused) return null;
  // Inline under the field: pull the row back to the screen edge so its
  // 20pt content padding lines the first chip up with the field's left edge.
  return (
    <View className="-mx-[20px]">
      <ChipRow value={value} onChange={onChange} />
    </View>
  );
}

/** Spread onto the email TextInputField to attach the iOS accessory. */
export const emailDomainAccessoryProps =
  Platform.OS === 'ios' ? { inputAccessoryViewID: EMAIL_DOMAIN_ACCESSORY_ID } : {};
