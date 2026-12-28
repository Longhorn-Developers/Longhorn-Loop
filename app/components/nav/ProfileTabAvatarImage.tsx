// The native glass bar's Profile icon as YOUR avatar (LOOP-396) — the same
// thing the classic bar's ProfileTabIcon shows, for the bar that can't render
// React views as icons.
//
// THE PROBLEM: NativeTabs gives each tab a UIImage (via react-native-screens),
// so the icon must be an image SOURCE, not a component. Two things the classic
// bar gets for free are therefore missing:
//  - the round mask. Passing the photo's URL straight through would load it
//    as a square (letterboxed, since the native loader scales to fit), because
//    UITabBarItem has no corner-radius or clip of its own;
//  - Bevo. A customized Bevo is react-native-svg paths with no image file
//    behind it at all.
//
// THE FIX: draw the avatar ourselves into an off-screen react-native-svg <Svg>
// — photo / legacy preset as an SVG <Image> clipped to a circle, or the Bevo
// head crop nested inside the same circle — and snapshot it with Svg's
// toDataURL(), which renders natively (UIGraphicsImageRenderer, at the screen's
// scale) to a PNG. The result goes to the tab as a data: URI with
// renderingMode "original", so the system leaves the colours alone. No new
// native dependency (react-native-view-shot / Skia would need a rebuild), and
// AvatarDisplay's precedence (photo > Bevo > legacy preset) is mirrored, so
// both bars agree on what your avatar is.
//
// SELECTED STATE: an original-mode image can't be tinted, so — like the
// classic bar — the ring marks the active tab: two snapshots, a thin muted ring
// for "not here" and a thicker accent ring for "here".
//
// Until both snapshots exist (first launch, a new photo still downloading) or
// when there is no avatar at all, the caller shows the drawn profile glyph
// instead, so the tab is never blank.

import { hasAvatar, type AvatarFields } from '@/app/components/profile/AvatarDisplay';
import { getAvatarSource } from '@/app/components/profile/AvatarPickerModal';
import BevoAvatar from '@/app/components/avatar/BevoAvatar';
import { useMyAvatarFields } from '@/app/components/ProfileTabIcon';
import { bevoBackgroundColor } from '@/shared/avatar';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { PixelRatio, View, type ImageSourcePropType } from 'react-native';
import Svg, { Circle, ClipPath, Defs, G, Image as SvgImage, Rect } from 'react-native-svg';

/**
 * Side of the avatar image, in points. The drawn glyphs are ~22pt inside their
 * 32pt canvas (scripts/render-native-tab-icons.mjs); a filled circle reads
 * optically smaller than an outline, so it gets a few points more — the same
 * correction ProfileTabIcon makes (22 against the glyphs' 18).
 */
const AVATAR_SIZE = 26;

const RING_WIDTH = { default: 1, selected: 2 } as const;

type Variant = keyof typeof RING_WIDTH;

export interface ProfileTabAvatarImage {
  /** Ready-to-use `src` for NativeTabs.Trigger.Icon, or null to use the glyph. */
  src: { default: ImageSourcePropType; selected: ImageSourcePropType } | null;
  /** Off-screen renderer; mount it anywhere inside the tabs layout. */
  renderer: React.ReactNode;
}

/**
 * Snapshots the signed-in user's avatar into round tab-bar images.
 *
 * `inactiveColor` / `activeColor` are the ring colours — pass theme colours so
 * the ring follows light / dark (a theme flip re-renders the snapshots).
 */
export function useProfileTabAvatarImage({
  activeColor,
  inactiveColor,
}: {
  activeColor: string;
  inactiveColor: string;
}): ProfileTabAvatarImage {
  const user = useMyAvatarFields();
  const show = !!user && hasAvatar(user);

  // Everything the picture depends on. A snapshot taken for an older signature
  // (previous photo, other theme) is never shown against a newer one.
  const signature = show
    ? JSON.stringify([
        user.profile_photo_url ?? null,
        user.avatar_config ?? null,
        user.avatar ?? null,
        activeColor,
        inactiveColor,
      ])
    : null;

  // `pending` collects the two snapshots for the current signature; once both
  // are in, they're promoted to `shown`, the pair the tab actually displays.
  // `shown` deliberately outlives a signature change: the signature includes
  // the ring colours, so every light / dark flip starts a re-snapshot, and
  // without the old pair the tab would drop back to the generic glyph for a
  // beat on each flip (longer while a photo re-downloads) — exactly the
  // "profile tab lost my photo" look LOOP-396 removes. Slightly off ring
  // colours for that beat are far less noticeable than the swap.
  const [shots, setShots] = useState<{
    pending: { signature: string; default?: ImageSourcePropType; selected?: ImageSourcePropType };
    shown: { default: ImageSourcePropType; selected: ImageSourcePropType } | null;
  } | null>(null);

  const onShot = useCallback((sig: string, variant: Variant, uri: string) => {
    const source: ImageSourcePropType = {
      uri,
      width: AVATAR_SIZE,
      height: AVATAR_SIZE,
      // The PNG is rendered at the screen's scale; saying so makes the loader
      // treat it as AVATAR_SIZE points rather than 3x that.
      scale: PixelRatio.get(),
    };
    setShots((prev) => {
      const base = prev?.pending.signature === sig ? prev.pending : { signature: sig };
      const pending = { ...base, [variant]: source };
      const shown =
        pending.default && pending.selected
          ? { default: pending.default, selected: pending.selected }
          : (prev?.shown ?? null);
      return { pending, shown };
    });
  }, []);

  // No avatar any more (signed out, photo and Bevo removed): forget the old
  // pair, so a later avatar never flashes the previous person's face while
  // its own snapshots render.
  useEffect(() => {
    if (!show) setShots(null);
  }, [show]);

  return {
    src: show ? (shots?.shown ?? null) : null,
    renderer:
      show && signature ? (
        // Off-screen, not hidden: toDataURL draws the view's content directly,
        // so it doesn't need to be on screen, but it does need to be laid out
        // (display: 'none' would give it no size).
        <View
          key={signature}
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{ position: 'absolute', left: -10000, top: -10000 }}
        >
          <AvatarSnapshot
            user={user}
            ringColor={inactiveColor}
            ringWidth={RING_WIDTH.default}
            onImage={(uri) => onShot(signature, 'default', uri)}
          />
          <AvatarSnapshot
            user={user}
            ringColor={activeColor}
            ringWidth={RING_WIDTH.selected}
            onImage={(uri) => onShot(signature, 'selected', uri)}
          />
        </View>
      ) : null,
  };
}

function AvatarSnapshot({
  user,
  ringColor,
  ringWidth,
  onImage,
}: {
  user: AvatarFields;
  ringColor: string;
  ringWidth: number;
  onImage: (uri: string) => void;
}) {
  const svgRef = useRef<Svg>(null);
  const done = useRef(false);
  const clipId = `tab-avatar-${useId().replace(/:/g, '')}`;

  const r = AVATAR_SIZE / 2;
  const legacy = user.profile_photo_url ? undefined : getAvatarSource(user.avatar);
  const imageHref = user.profile_photo_url ? { uri: user.profile_photo_url } : legacy;
  // Bevo only when there's no photo — AvatarDisplay's precedence.
  const bevo = !user.profile_photo_url && user.avatar_config ? user.avatar_config : null;

  const capture = useCallback(() => {
    if (done.current) return;
    // One frame after "loaded / laid out", so the native view has actually
    // received the new content before it is drawn.
    requestAnimationFrame(() => {
      svgRef.current?.toDataURL((base64) => {
        if (done.current || !base64) return;
        done.current = true;
        // iOS wraps the base64 at 76 columns; a data: URI must be one line.
        onImage(`data:image/png;base64,${base64.replace(/\s/g, '')}`);
      });
    });
  }, [onImage]);

  // Bevo is pure vector, so there is nothing to wait for beyond layout; the
  // image branches wait for the SVG <Image>'s onLoad instead (a photo can take
  // a while, and snapshotting before it arrives would bake in an empty ring).
  useEffect(() => {
    if (!bevo) return;
    const t = setTimeout(capture, 0);
    return () => clearTimeout(t);
  }, [bevo, capture]);

  return (
    <Svg ref={svgRef} width={AVATAR_SIZE} height={AVATAR_SIZE}>
      <Defs>
        <ClipPath id={clipId}>
          <Circle cx={r} cy={r} r={r} />
        </ClipPath>
      </Defs>
      <G clipPath={`url(#${clipId})`}>
        {bevo ? (
          <>
            <Rect
              x={0}
              y={0}
              width={AVATAR_SIZE}
              height={AVATAR_SIZE}
              fill={bevoBackgroundColor(bevo)}
            />
            <BevoAvatar config={bevo} crop="head" size={AVATAR_SIZE} />
          </>
        ) : imageHref ? (
          <SvgImage
            href={imageHref}
            x={0}
            y={0}
            width={AVATAR_SIZE}
            height={AVATAR_SIZE}
            // "slice" is SVG's cover: fill the circle, crop the overflow —
            // what AvatarDisplay's resizeMode="cover" does.
            preserveAspectRatio="xMidYMid slice"
            onLoad={capture}
          />
        ) : null}
      </G>
      {/* Inset by half the stroke so the whole ring stays inside the image. */}
      <Circle
        cx={r}
        cy={r}
        r={r - ringWidth / 2}
        stroke={ringColor}
        strokeWidth={ringWidth}
        fill="none"
      />
    </Svg>
  );
}
