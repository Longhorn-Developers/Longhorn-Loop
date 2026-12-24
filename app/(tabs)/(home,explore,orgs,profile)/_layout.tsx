// One Stack per tab, so the tab bar stays on screen under pushed screens.
//
// Before native tabs, the org console, event detail, public profiles and See
// all were pushed on the ROOT stack, above the whole tab navigator, so the bar
// vanished the moment you opened anything. Native tabs can't fix that with a
// hidden tab the way the JS bar did for /view-all: a `hidden` native tab can't
// be navigated to at all. The standard shape is a Stack inside each tab.
//
// The folder name is an expo-router ARRAY GROUP. This one file becomes the
// layout of `(home)`, `(explore)`, `(orgs)` and `(profile)`, and every route
// below it (org/[id]/*, event/[id]/*, user/[id], view-all) exists once in each
// of those four stacks. The tab's own root screen lives in its single group
// folder next to this one — `(home)/home.tsx` and friends — and merges into
// the same directory, so each stack is "that tab's screen + the shared ones".
//
// Groups are not part of the URL, so /org/5 is still /org/5 and no
// router.push string changed. When a path matches all four copies, expo-router
// picks the one whose groups match where you are now (getStateFromPath's
// route sorter), so pushing /org/5 from Explore stays in Explore's stack.
//
// Create is deliberately NOT in the array: it is a one-screen wizard with no
// in-tab pushes, and an org console stacked on top of a half-filled form would
// be confusing. Its two exits (Post and Save draft) name the tab they land in.

import { useThemeColors } from '@/app/lib/themeColors';
import { Stack } from 'expo-router';
import { useStackAnimation } from '@/app/lib/motion';

/**
 * Each tab's bottom screen. Keyed by group name, without the parentheses —
 * that is how expo-router reads per-group settings from an array-group layout
 * (layoutAnchor.ts, `settings[groupName]`).
 *
 * Without this, a stack that mounts straight onto a shared route (a deep link
 * to /event/5, or a root screen opening /org/5 in a tab) would have nothing
 * under it, and its back button would have nowhere to go. It also stops a
 * freshly selected tab from opening on whichever child sorts first
 * alphabetically (`event/[id]/feedback`) instead of the tab's own screen.
 */
export const unstable_settings = {
  home: { anchor: 'home' },
  explore: { anchor: 'explore' },
  orgs: { anchor: 'orgs' },
  profile: { anchor: 'profile' },
};

export default function TabStackLayout() {
  const colors = useThemeColors();
  const animation = useStackAnimation();

  return (
    // Same two options as the root stack in app/_layout.tsx, for the same
    // reasons: every screen draws its own header, and contentStyle is the
    // canvas painted behind a push/pop — left at its white default, every
    // transition flashed white in dark mode.
    <Stack
      screenOptions={{
        headerShown: false,
        // Same push animation as the root stack, so an event opened from a tab
        // moves like a settings screen opened from the root. See lib/motion.ts.
        animation,
        contentStyle: { backgroundColor: colors.background },
      }}
    >
      {/* The tab's own screen (home / explore / orgs / profile) is not listed:
          it needs no options, and naming the other three here would warn in
          every stack that doesn't have them. */}

      {/* The See all grid. Opens from Home and Explore; its back arrow is
          router.back(), which now simply pops this stack. It used to be a
          buttonless JS tab purely so the bar stayed visible. */}
      <Stack.Screen name="view-all" />

      {/* Event detail + nested screens */}
      <Stack.Screen name="event/[id]/index" />
      <Stack.Screen name="event/[id]/report" />
      <Stack.Screen name="event/[id]/report-success" />
      {/* Report a person, org or org post. */}
      <Stack.Screen name="report/[type]/[id]" />
      {/* The attendee's feedback form (LOOP-375). */}
      <Stack.Screen name="event/[id]/feedback" />

      {/* Public profiles — somebody else's, and an org's (LOOP-180). The org
          one is a sibling of the console below, not a tab inside it: different
          audience, different endpoints. */}
      <Stack.Screen name="user/[id]" />
      <Stack.Screen name="org/[id]/profile" />

      {/* Org Management console. Registration (org/register) stays on the
          root stack: it is a one-off full-screen flow. */}
      <Stack.Screen name="org/[id]/index" />
      <Stack.Screen name="org/[id]/notifications" />
      {/* How people join (LOOP-367), from People > Requests. */}
      <Stack.Screen name="org/[id]/join-settings" />
      {/* Dues tracking (LOOP-340), from People > Members. */}
      <Stack.Screen name="org/[id]/dues" />
      {/* Live check-in, the officer side (LOOP-366). The MEMBER side —
          checkin/scan and checkin/[eventId] — stays on the root stack; see the
          comment there. */}
      <Stack.Screen name="org/[id]/checkin/[eventId]" />
      {/* Feedback Form, the officer side (LOOP-375). */}
      <Stack.Screen name="org/[id]/feedback/[eventId]" />
      {/* Point Requests review (LOOP-379), from the Points tab. */}
      <Stack.Screen name="org/[id]/point-requests" />
      {/* Post Update composer (LOOP-377): Overview, Message going, Updates. */}
      <Stack.Screen name="org/[id]/post" />
      {/* Export Roster (LOOP-381), from the Overview quick action. */}
      <Stack.Screen name="org/[id]/export" />
      {/* Member points (LOOP-380): Your points, then Select a point and
          Request Points. */}
      <Stack.Screen name="org/[id]/points/index" />
      <Stack.Screen name="org/[id]/points/select" />
      <Stack.Screen name="org/[id]/points/request/[eventId]" />
    </Stack>
  );
}
