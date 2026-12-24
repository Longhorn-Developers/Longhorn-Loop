// The org page's ••• sheet (LOOP-335).
//
// Figma: "Org Page (People Selected)", third variant (10034:39367). The frame
// lists six rows; this ships the ones that work:
//
//   Share organization   built (lib/shareOrg)
//   Copy Link            built, web only -- see lib/shareOrg for why
//   Notification settings  not in the frame; it is the old gear's job. The
//                        redesigned cover has one button, the •••, so the
//                        followed-org notification drawer moved in here rather
//                        than losing its only entry point on this page.
//   Mute updates         built (LOOP-339): PUT /orgs/:id/mute. Shown only to
//                        followers -- the server 409s anyone else, and there
//                        is nothing to mute without a follow. Flips to
//                        "Unmute updates" while muted.
//   Report organization  built: opens /report/org/:id. A person reads it;
//                        reports never hide an org on their own. Left out for
//                        the org's own team.
//   Hide this org, Block
//                        NOT RENDERED. Each needs rules nobody has decided yet
//                        (what a block does to feeds, how Hide differs from
//                        Block), and a Block row
//                        that does nothing is worse than no row -- someone
//                        reaching for it is usually trying to get away from
//                        something.

import DragDismissSheet from '@/app/components/modals/DragDismissSheet';
import { canCopyOrgLink, copyOrgLink, shareOrg } from '@/app/lib/shareOrg';
import { useThemeColors } from '@/app/lib/themeColors';
import { LinkIcon } from '@/assets/icons/LhlOrgsIcons';
import BellIcon from '@/assets/images/bell.svg';
import FlagIcon from '@/assets/images/flag.svg';
import ShareIcon from '@/assets/images/share.svg';
import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

/**
 * A bell with a slash, for Mute. Drawn here rather than reusing bell.svg so it
 * doesn't read as a second "Notification settings" row directly below.
 */
function BellOffIcon({ size = 14, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16" fill="none">
      <Path
        d="M4.2 6.6a3.8 3.8 0 0 1 6.3-2.9M11.8 6.9v2.3l1.3 2.2H5.4M2.9 11.4h.3l1-1.7"
        stroke={color}
        strokeWidth={1.3}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M6.6 13.2a1.6 1.6 0 0 0 2.8 0M2.5 2.5l11 11"
        stroke={color}
        strokeWidth={1.3}
        strokeLinecap="round"
      />
    </Svg>
  );
}

function SheetRow({
  icon,
  label,
  detail,
  onPress,
  last = false,
  disabled = false,
}: {
  icon: React.ReactNode;
  label: string;
  detail?: string;
  onPress: () => void;
  last?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      className={`min-h-[52px] flex-row items-center gap-[14px] py-[10px] ${
        last ? '' : 'border-b border-lhlBorderSoft'
      }`}
    >
      <View className="h-[28px] w-[28px] items-center justify-center rounded-[6px] bg-lhlBrandTint">
        {icon}
      </View>
      <View className="flex-1">
        <Text className="font-roboto text-[15px] leading-[18px] text-lhlInk">{label}</Text>
        {detail ? (
          <Text className="font-roboto text-[12px] leading-[15px] text-lhlSecondaryTextGrey">
            {detail}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

export interface OrgMuteControl {
  muted: boolean;
  pending: boolean;
  /** Called with the state to switch TO. */
  onChange: (muted: boolean) => void;
}

export default function OrgActionSheet({
  visible,
  onClose,
  org,
  onOpenNotifications,
  mute,
  onReport,
}: {
  visible: boolean;
  onClose: () => void;
  org: { id: number; name: string } | undefined;
  onOpenNotifications: () => void;
  /** Present only when the viewer follows the org; see the file header. */
  mute?: OrgMuteControl;
  /** Absent for the org's own team. */
  onReport?: () => void;
}) {
  const colors = useThemeColors();
  const [notice, setNotice] = useState<string | null>(null);

  const close = () => {
    setNotice(null);
    onClose();
  };

  return (
    <DragDismissSheet visible={visible} onClose={close} sheetStyle={{ paddingHorizontal: 20 }}>
      {org ? (
        <View className="pb-[24px]">
          <SheetRow
            icon={<ShareIcon width={14} height={14} color={colors.ink} />}
            label="Share organization"
            onPress={async () => {
              const outcome = await shareOrg(org);
              if (outcome === 'copied') setNotice('Link copied');
              else if (outcome === 'failed') setNotice('Couldn’t share this page.');
              else close();
            }}
          />
          {canCopyOrgLink() ? (
            <SheetRow
              icon={<LinkIcon size={14} color={colors.ink} />}
              label="Copy Link"
              onPress={async () => {
                const outcome = await copyOrgLink(org.id);
                setNotice(outcome === 'copied' ? 'Link copied' : 'Couldn’t copy the link.');
              }}
            />
          ) : null}
          {mute ? (
            <SheetRow
              icon={<BellOffIcon size={14} color={colors.ink} />}
              label={mute.muted ? 'Unmute updates' : 'Mute updates'}
              detail={
                mute.muted
                  ? `You’re still following, but ${org.name} can’t notify you`
                  : 'Stop notifications, keep following'
              }
              disabled={mute.pending}
              onPress={() => mute.onChange(!mute.muted)}
            />
          ) : null}
          <SheetRow
            icon={<BellIcon width={14} height={14} color={colors.ink} />}
            label="Notification settings"
            detail="What the orgs you follow can notify you about"
            last={!onReport}
            onPress={() => {
              close();
              onOpenNotifications();
            }}
          />
          {onReport ? (
            <SheetRow
              icon={<FlagIcon width={12} height={14} />}
              label="Report organization"
              last
              onPress={() => {
                close();
                onReport();
              }}
            />
          ) : null}
          {notice ? (
            <Text
              accessibilityLiveRegion="polite"
              className="font-roboto mt-[8px] text-center text-[12px] text-lhlSecondaryTextGrey"
            >
              {notice}
            </Text>
          ) : null}
        </View>
      ) : null}
    </DragDismissSheet>
  );
}
