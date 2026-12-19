// A sideways swipe between two side-by-side views of one screen: My Orgs /
// Discover on the Orgs tab, the list / the map on Explore.
//
// The views are not a pager (two pages laid side by side and scrolled). Each
// screen keeps its own layout and its own vertical scrolling; this only adds
// a pan that, past a threshold, asks the screen to switch, and a short
// slide-through so the switch reads as travelling in the swipe's direction:
// the current view follows the finger a little, slides out, and the other one
// slides in from the opposite side. The same slide runs for a tap on the
// screen's own toggle (slideTo), so both ways of switching look alike.
//
// MADE TO BE DELIBERATE. A sideways flick while scrolling should not throw you
// onto the other view. So:
//  - the pan only starts after `activateAfter` points sideways, and fails as
//    soon as the finger moves `failAfterY` points vertically first (it is a
//    scroll then);
//  - it commits only past `commitFraction` of the screen width or on a fast
//    fling, otherwise it springs back;
//  - a direction with nothing to go to resists instead of moving, which says
//    "this moves, just not that way";
//  - `edgeWidth` limits where a swipe may START to a strip at the left edge,
//    for views that use sideways drags themselves (a map pans; only a swipe
//    in from its left edge is a switch). It is the gesture's hitSlop, so a
//    drag that starts anywhere else never reaches this pan at all, rather
//    than starting it and being ignored -- an ignored pan would still have
//    taken the drag away from the map.
//
// Horizontal ScrollViews inside the swiped area must be gesture-handler's
// ScrollView, not React Native's: RNGH arbitrates its own scroll views against
// this pan (the scroll view claims a drag first and the swipe never starts),
// but cannot see a core ScrollView, and would steal that drag from it.

import { useWindowDimensions } from 'react-native';
import { Gesture } from 'react-native-gesture-handler';
import {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import * as haptics from '@/app/lib/haptics';

/** -1: swiped toward the left (go "next"); 1: toward the right (go "back"). */
export type SwipeDirection = -1 | 1;

const SPRING = { damping: 24, stiffness: 260, mass: 0.9 };
/** How far the view travels while sliding out / in, as a share of the width. */
const SLIDE_FRACTION = 0.22;
const SLIDE_OUT_MS = 110;
const SLIDE_IN_MS = 200;

export function useSwipeSwitch({
  canSwipe,
  onSwitch,
  activateAfter = 20,
  commitFraction = 0.25,
  commitVelocity = 700,
  failAfterY = 12,
  edgeWidth,
  enabled = true,
}: {
  /** Whether there is a view to go to in this direction. Read on the JS thread at render. */
  canSwipe: (direction: SwipeDirection) => boolean;
  /** Switch the screen's state. Called at the midpoint of the slide. */
  onSwitch: (direction: SwipeDirection) => void;
  activateAfter?: number;
  commitFraction?: number;
  commitVelocity?: number;
  /** Vertical travel that turns the touch into a scroll instead. */
  failAfterY?: number;
  /** If set, a swipe must start within this many points of the left edge. */
  edgeWidth?: number;
  enabled?: boolean;
}) {
  const { width } = useWindowDimensions();
  const dragX = useSharedValue(0);

  // Plain booleans for the worklets: they cannot call canSwipe themselves.
  const canLeft = canSwipe(-1);
  const canRight = canSwipe(1);

  const finish = (direction: SwipeDirection) => {
    haptics.select();
    onSwitch(direction);
  };

  // Out in the swipe's direction, switch, then in from the other side.
  const slide = (direction: SwipeDirection, from: number) => {
    'worklet';
    dragX.value = from;
    dragX.value = withTiming(
      direction * width * SLIDE_FRACTION,
      { duration: SLIDE_OUT_MS, easing: Easing.in(Easing.quad) },
      (done) => {
        if (!done) return;
        runOnJS(finish)(direction);
        dragX.value = -direction * width * SLIDE_FRACTION;
        dragX.value = withTiming(0, {
          duration: SLIDE_IN_MS,
          easing: Easing.out(Easing.cubic),
        });
      },
    );
  };

  /** The same slide for a tap on the screen's own toggle. */
  const slideTo = (direction: SwipeDirection) => {
    if (direction === -1 ? !canLeft : !canRight) return;
    slide(direction, dragX.value);
  };

  let gesture = Gesture.Pan()
    .enabled(enabled)
    .activeOffsetX([-activateAfter, activateAfter])
    .failOffsetY([-failAfterY, failAfterY])
    .onUpdate((e) => {
      const allowed = e.translationX < 0 ? canLeft : canRight;
      // Follows the finger at a third of its travel: enough to feel attached,
      // not so much that the view looks like it is leaving before commit.
      // With nowhere to go it resists harder still.
      dragX.value = e.translationX * (allowed ? 0.35 : 0.08);
    })
    .onEnd((e) => {
      const direction: SwipeDirection = e.translationX < 0 ? -1 : 1;
      const allowed = direction === -1 ? canLeft : canRight;
      const far = Math.abs(e.translationX) > width * commitFraction;
      const fast = Math.abs(e.velocityX) > commitVelocity && Math.sign(e.velocityX) === direction;
      if (allowed && (far || fast)) {
        slide(direction, dragX.value);
      } else {
        dragX.value = withSpring(0, SPRING);
      }
    })
    .onFinalize(() => {
      // A cancelled gesture (a call, the app backgrounding) must not leave the
      // view parked off-centre.
      if (dragX.value !== 0 && Math.abs(dragX.value) < width * 0.1) {
        dragX.value = withSpring(0, SPRING);
      }
    });

  if (edgeWidth !== undefined) gesture = gesture.hitSlop({ left: 0, width: edgeWidth });

  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: dragX.value }],
    opacity: 1 - Math.min(0.6, (Math.abs(dragX.value) / (width * SLIDE_FRACTION)) * 0.6),
  }));

  return { gesture, style, slideTo };
}
