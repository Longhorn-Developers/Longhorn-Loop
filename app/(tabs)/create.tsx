import DiscoveryBucket from '@/app/components/create-event/DiscoveryBucket';
import EventPreview from '@/app/components/create-event/EventPreview';
import EventDetails from '@/app/components/create-event/EventDetails';
import EventPosted from '@/app/components/create-event/EventPosted';
import InterestTags from '@/app/components/create-event/InterestTags';
import ReviewPost from '@/app/components/create-event/ReviewPost';
import WhenIsIt from '@/app/components/create-event/WhenIsIt';
import WhosPosting from '@/app/components/create-event/WhosPosting';
import {
  CREATE_EVENT_SCREENS,
  useCreateEvent,
  type CreateEventScreen,
} from '@/app/context/CreateEventContext';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { api } from '@/app/lib/api';
import { MOTION } from '@/app/lib/motion';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  FadeInLeft,
  FadeInRight,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

const STEP_SCREENS: Record<CreateEventScreen, React.ComponentType> = {
  whosPosting: WhosPosting,
  discoveryBucket: DiscoveryBucket,
  interestTags: InterestTags,
  eventDetails: EventDetails,
  whenIsIt: WhenIsIt,
  // Not a numbered step (no progress bar), but a screen in the same line, so
  // Back and the edge swipe from it land on "When is it?" (LOOP-399).
  review: ReviewPost,
};

/** How far in from the left edge a drag must start to count as a back swipe. */
const EDGE_WIDTH = 28;
/** Drag past this share of the screen, or flick faster, and the step commits. */
const COMMIT_FRACTION = 0.35;
const COMMIT_VELOCITY = 800;
const SPRING = { damping: 26, stiffness: 260, mass: 0.9 };

/** The entrance for a step that has just mounted, or none. */
function enteringFor(direction: 'forward' | 'backward' | 'none', skip: boolean) {
  if (skip || direction === 'none') return undefined;
  const enter = direction === 'forward' ? FadeInRight : FadeInLeft;
  return enter.duration(MOTION.slow).easing(Easing.out(Easing.cubic));
}

/** iOS's rubber band, for the step-1 case where there is nothing behind. */
function resist(overshoot: number, dimension: number): number {
  'worklet';
  return (1 - 1 / ((overshoot * 0.55) / dimension + 1)) * dimension;
}

/**
 * `?postAs=<orgId>`: open on "Who's Posting?" with that org selected. Org
 * registration sends people here when they finish, and it sits on the root stack,
 * outside CreateEventProvider, so it can't set the poster itself.
 *
 * The org is looked up in /orgs/mine, not taken from the URL, so a link can only
 * ever select an org you can really post as. Anything already typed is kept.
 */
function usePostAsParam() {
  const router = useRouter();
  const { postAs } = useLocalSearchParams<{ postAs?: string }>();
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;
  const { update, goToStep, setPreviewing, setPosted } = useCreateEvent();
  const mine = useQuery({
    queryKey: orgKeys.mine(),
    queryFn: () =>
      api.get<{ organizations: { id: number; name: string; role: 'admin' | 'editor' }[] }>(
        '/orgs/mine',
        { token },
      ),
    enabled: !!token && !!postAs,
  });
  const org = postAs ? mine.data?.organizations.find((o) => String(o.id) === postAs) : undefined;

  useEffect(() => {
    if (!org) return;
    setPosted(null);
    setPreviewing(false);
    goToStep(0);
    update({
      poster: {
        kind: 'org',
        id: String(org.id),
        name: org.name,
        role: org.role === 'admin' ? 'Admin' : 'Editor',
      },
    });
    // Cleared so a later visit to the tab doesn't select it again.
    router.setParams({ postAs: undefined });
    // The context's functions are new every render; the org arriving is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [org]);
}

// The create tab shows one step at a time. Because it lives under (tabs), the
// tab bar stays mounted, and the step index lives in CreateEventContext, so
// switching tabs and coming back lands on the same step with data intact.
export default function CreateEventTab() {
  usePostAsParam();
  const tabBarOverlap = useTabBarOverlap();
  const { step, stepIndex, goBack, previewing, stepDirection, posted } = useCreateEvent();
  const colors = useThemeColors();
  const { width } = useWindowDimensions();

  const dragX = useSharedValue(0);
  /** Whether this particular touch began in the edge strip. */
  const fromEdge = useSharedValue(false);
  /**
   * Mounts the previous step behind the current one, but only while a back
   * swipe is actually in flight. Keeping it mounted the whole time would mean
   * two step screens live at once for the entire flow, and EventDetails
   * alone carries an image picker and three collapsible editors.
   */
  // The index of the step mounted behind, or null when nothing is. An index
  // rather than a flag: it is fixed when the drag starts, so after a commit
  // (stepIndex already moved back) the layer behind keeps showing the step
  // you swiped to, not the one before THAT, for the frames until it is
  // dropped (see commitBack).
  const [behindIndex, setBehindIndex] = useState<number | null>(null);

  const canGoBack = stepIndex > 0 && !previewing && !posted;

  /**
   * Set when a back swipe commits, cleared once that step has mounted. A ref,
   * not state: it must be readable in the very render goBack() triggers, and
   * setting state here would cost a second render of a whole wizard step.
   */
  const swipeCommit = useRef(false);
  useEffect(() => {
    swipeCommit.current = false;
  }, [step]);

  const beginDrag = useCallback(
    () => setBehindIndex(stepIndex > 0 ? stepIndex - 1 : null),
    [stepIndex],
  );
  const endDrag = useCallback(() => setBehindIndex(null), []);

  /**
   * Commit, and why there is no flash here.
   *
   * The previous screen is already rendered behind at rest. When this runs,
   * goBack() makes the FRONT layer render that same component, and the front
   * returns to 0 only once it has (see the body) -- so it comes back over
   * identical content and the seam is invisible. Parallaxing the back layer
   * would break exactly that.
   */
  const commitBack = useCallback(() => {
    // Tell the render this back came from the swipe, so it does not also play
    // the "back" entrance — see the comment where `entering` is chosen.
    swipeCommit.current = true;
    goBack();
    // NOT dragX = 0 here. That reset reaches the screen on the very next UI
    // frame, but the front layer needs a few frames to BUILD the previous
    // step -- so for those frames the step you just swiped away slid back over
    // everything and then got replaced, which was the stutter on a swipe back
    // (a tap on the step indicator has no drag, so it never showed there).
    // The front stays parked off-screen while it renders, with the identical
    // layer behind still showing; two animation frames later (React commits,
    // then that commit is drawn) it comes back over identical content and the
    // layer behind is dropped. Nothing visibly moves at any point.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        dragX.set(0);
        setBehindIndex(null);
      }),
    );
  }, [goBack, dragX]);

  const edgeSwipe = Gesture.Pan()
    // The pan only ever HEARS touches that land in the left edge strip.
    //
    // It used to listen across the whole screen and throw non-edge touches
    // away in onBegin. But onBegin runs after the pan has already taken the
    // touch, so every vertical drag on every step had to be arbitrated between
    // this pan and the step's ScrollView -- and the ScrollView lost: the
    // wizard was reported not to scroll, leaving anything below the fold
    // (Continue, Save as draft, the Extras fields) unreachable. SettingsDrawer hit the
    // same thing and fixed it the same way; DragDismissSheet and
    // ExploreListPanel avoid it by keeping their pans off their lists.
    //
    // hitSlop is a hit area on the gesture, not a view laid over the screen,
    // so it does not swallow taps the way an overlay strip would: the header's
    // back arrow, partly inside these 28pt, still gets its press.
    .hitSlop({ left: 0, width: EDGE_WIDTH })
    // Claim only clear rightward drags, and let vertical scrolling win first.
    .activeOffsetX([20, 9999])
    .failOffsetY([-18, 18])
    .onBegin((e) => {
      // Kept alongside hitSlop as a second check on where the finger landed,
      // so a platform that ignores a width-only hitSlop still only drags from
      // the edge.
      //
      // This records WHERE the touch started and nothing else. Mounting the
      // layer behind used to happen here too, and that was the jitter: onBegin
      // fires on touch-DOWN, so every tap landing within 28pt of the left edge
      // mounted an entire screen behind the current one and unmounted it again
      // a moment later. Step 1 has no previous screen, which is exactly why it
      // only showed up from step 2 onward.
      fromEdge.value = e.x < EDGE_WIDTH;
    })
    .onStart(() => {
      // Activation, not touch-down. The pan needs 20pt of travel to get here,
      // so this only runs on a real drag -- and at 20pt of a 375pt screen the
      // layer behind is a sliver, so the frame the mount costs is hidden under
      // the front screen rather than being the first thing you see.
      if (fromEdge.value) runOnJS(beginDrag)();
    })
    .onUpdate((e) => {
      if (!fromEdge.value) return;
      const raw = Math.max(0, e.translationX);
      // On step 1 there is nothing behind, so the screen resists instead of
      // sliding. That answers the gesture -- it says "this does move, just not
      // here" -- where ignoring it entirely reads as the app being frozen.
      dragX.value = canGoBack ? raw : resist(raw, width);
    })
    .onEnd((e) => {
      if (!fromEdge.value) return;
      const far = dragX.value > width * COMMIT_FRACTION;
      const fast = e.velocityX > COMMIT_VELOCITY;
      if (canGoBack && (far || fast)) {
        dragX.value = withTiming(width, { duration: 180 }, (finished) => {
          if (finished) runOnJS(commitBack)();
        });
      } else {
        dragX.value = withSpring(0, SPRING, (finished) => {
          if (finished) runOnJS(endDrag)();
        });
      }
    })
    .onFinalize(() => {
      // Safety net for a gesture that is cancelled between activating and
      // ending -- an incoming call, the app backgrounding. Without it the
      // layer behind stays mounted until the next swipe.
      if (dragX.value === 0) runOnJS(endDrag)();
    });

  const frontStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: dragX.value }],
  }));

  // The preview replaces the step rather than stacking over it, so the tab bar
  // stays put and Back lands exactly where you left off — the step index never
  // moved. It takes no swipe: its own Back button is the way out, and a step
  // index that never moved has nothing to swipe between.
  if (previewing) return <EventPreview />;

  // "Posted" (LOOP-399) stands in for the whole wizard until it is dismissed.
  // The draft behind it has already been reset, so there is nothing to swipe
  // back to -- and a swipe that revealed an empty step 1 would read as the
  // post having been lost.
  if (posted) {
    return (
      <View
        style={[styles.fill, { paddingBottom: tabBarOverlap, backgroundColor: colors.background }]}
      >
        <EventPosted />
      </View>
    );
  }

  // Reading the ref during render is deliberate: it is written immediately
  // before goBack() in the same handler, so the render that publishes the new
  // step is the one that reads it (the same pattern stepDirection uses in
  // CreateEventContext).
  const skipEnter = swipeCommit.current;

  const StepScreen = STEP_SCREENS[step];
  const PreviousScreen =
    behindIndex !== null ? STEP_SCREENS[CREATE_EVENT_SCREENS[behindIndex]] : null;

  return (
    // The step screens end in fixed buttons, so they stop above a floating
    // glass tab bar rather than scrolling under it (LOOP-328).
    <GestureHandlerRootView
      style={[styles.fill, { paddingBottom: tabBarOverlap, backgroundColor: colors.background }]}
    >
      <GestureDetector gesture={edgeSwipe}>
        <View style={styles.fill}>
          {PreviousScreen ? (
            // Painted rather than transparent: this mounts one frame before it
            // is first visible, and an unpainted frame reads as a white flash
            // in dark mode.
            <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}>
              <PreviousScreen />
            </View>
          ) : null}

          {/* Opaque on purpose: the layer behind is a whole other screen, and
              a translucent front would show both at once through the drag. */}
          <Animated.View style={[styles.fill, { backgroundColor: colors.background }, frontStyle]}>
            {/* The new step eases in, in the direction you are travelling: from the
                right going forward, from the left going back — a short slide with
                a fade, where this used to be an instant swap.

                Keyed on the step so each one mounts fresh and plays it.

                The one exception is a back SWIPE. That gesture has already shown
                the previous step full-size behind your finger, and fading it in
                again at the commit would blink it out and back in, so the swipe
                path skips the entrance (swipeCommit). Back via the header arrow,
                or by tapping an earlier step, does play it. Under the OS Reduce
                Motion setting reanimated skips all of this: an instant swap. */}
            <Animated.View
              key={step}
              style={styles.fill}
              entering={enteringFor(stepDirection, skipEnter)}
            >
              <StepScreen />
            </Animated.View>
          </Animated.View>
        </View>
      </GestureDetector>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
