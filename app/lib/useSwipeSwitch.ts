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
//  - for a view that uses sideways drags itself (a map pans), the screen
//    attaches the gesture to a thin strip over that view's left edge instead
//    of to the whole view (see explore.tsx). A pan on an ancestor of the map
//    never sees the touch at all: the map's own native pan recognizer claims
//    it first. A strip ON TOP of the map gets the touch before the map does.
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
  enabled?: boolean;
}) {
  const { width } = useWindowDimensions();
  const dragX = useSharedValue(0);
  // 0 while the incoming view is being built (see finish), so it is never
  // seen half-rendered or parked on the wrong side.
  const veil = useSharedValue(1);

  // Plain booleans for the worklets: they cannot call canSwipe themselves.
  const canLeft = canSwipe(-1);
  const canRight = canSwipe(1);

  const slideIn = (direction: SwipeDirection) => {
    dragX.set(-direction * width * SLIDE_FRACTION);
    veil.set(1);
    dragX.set(withTiming(0, { duration: SLIDE_IN_MS, easing: Easing.out(Easing.cubic) }));
  };

  // The switch, then the slide in -- but only once the new view has rendered.
  // Starting the slide in the same frame as the state change meant its first
  // frames ran while React was still building the incoming view, which is the
  // stutter as it settled. Two animation frames: the first lets React commit,
  // the second lets that commit reach the screen.
  const finish = (direction: SwipeDirection) => {
    haptics.select();
    onSwitch(direction);
    requestAnimationFrame(() => requestAnimationFrame(() => slideIn(direction)));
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
        veil.value = 0;
        runOnJS(finish)(direction);
      },
    );
  };

  /** The same slide for a tap on the screen's own toggle. */
  const slideTo = (direction: SwipeDirection) => {
    if (direction === -1 ? !canLeft : !canRight) return;
    slide(direction, dragX.value);
  };

  const gesture = Gesture.Pan()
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

  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: dragX.value }],
    opacity:
      veil.value * (1 - Math.min(0.6, (Math.abs(dragX.value) / (width * SLIDE_FRACTION)) * 0.6)),
  }));

  return { gesture, style, slideTo };
}
