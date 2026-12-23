// Opening a tab screen (event detail, org console, a profile) from a screen
// that sits on the ROOT stack, above the tabs: Notifications, Settings, Past
// Events, the check-in result.
//
// Those routes used to be root-stack screens too, so a plain router.push from
// Notifications stacked the event on top and Back returned to Notifications.
// They now live in a Stack inside each tab (so the tab bar stays visible), and
// a push from a root screen no longer does what it looks like:
//
//  - The root stack's PUSH/NAVIGATE/REPLACE for "(tabs)" never reuses the tab
//    navigator already underneath. StackRouter only reuses a route by name
//    when it is the CURRENT route or the action carries `pop` — so it mints a
//    SECOND tab navigator on top of the root screen. Its back button then pops
//    to that copy's Home, and (tabs) has gestureEnabled: false, so you can't
//    swipe out either.
//  - Which tab it lands in is a guess. With no tab group in the current URL
//    (/notifications has none), getStateFromPath's sorter has nothing to
//    prefer and falls back to file order.
//
// So: dismiss back down to the existing (tabs) — router.dismissTo is a POP_TO,
// which DOES reuse it — and name the tab explicitly, the one the user was on
// before opening the root screen. Back from the event then lands on that tab.
// What you lose is the root screen itself in the history (Back from the event
// returns to the tab, not to Notifications); keeping it would mean moving
// Notifications and Settings into the tabs too.
//
// One caller is NOT on the root stack: Profile's settings drawer renders the
// same Settings screen INSIDE the Profile tab, and its "Manage" button goes
// through here. From there dismissTo is actively harmful. expo-router resolves
// a POP_TO down the focused chain — root, then the tab navigator, then the
// Profile stack — and hands it to that stack, which has no org console to pop
// to. StackRouter's POP_TO then falls back to REPLACING the current route, so
// the stack goes from [profile] to [console] and the Profile screen is gone.
// The console's Back (router.back) finds nothing to pop, bubbles to the tab
// navigator, and backBehavior="history" switches to whatever tab you were on
// before — the "Back takes me to the Orgs tab and Profile is stuck on the
// console" bug. Aimed at the tab navigator instead ('/(tabs)/create'), the
// POP_TO is unhandled and nothing happens at all.
//
// So when the focused chain already runs through (tabs), this navigates
// instead: a NAVIGATE pushes onto the current tab's stack ([profile, console])
// or switches tab, which is what a plain push would have done before the
// tabs grew their own stacks.

import { type Href, useRootNavigationState, useRouter } from 'expo-router';
import { useCallback } from 'react';

/** The tabs whose Stack carries the shared routes ((home,explore,orgs,profile)/_layout.tsx). */
const STACKED_TAB_GROUPS = ['(home)', '(explore)', '(orgs)', '(profile)'] as const;

/** Where a shared route opens when the tab underneath has no stack (Create) or isn't known. */
const FALLBACK_TAB_GROUP = '(home)';

type RouteLike = {
  name: string;
  state?: { index?: number; routes: RouteLike[] };
};

type StateLike = { index?: number; routes: RouteLike[] };

/** Depth-first search for the (tabs) route anywhere in the navigation tree. */
function findTabsRoute(routes: readonly RouteLike[] | undefined): RouteLike | undefined {
  for (const route of routes ?? []) {
    if (route.name === '(tabs)') return route;
    const nested = findTabsRoute(route.state?.routes);
    if (nested) return nested;
  }
  return undefined;
}

/**
 * True when the FOCUSED chain from the root reaches (tabs): the caller is
 * rendered inside a tab (Profile's settings drawer), not on a root-stack screen
 * above the tabs. Walks the chain rather than checking the root's focused route
 * by name because the root state can be wrapped in expo-router's internal slot
 * route, so (tabs) may sit one level down.
 */
function isTabsFocused(state: StateLike | undefined): boolean {
  const route = state?.routes[state.index ?? state.routes.length - 1];
  if (!route) return false;
  if (route.name === '(tabs)') return true;
  return isTabsFocused(route.state);
}

/**
 * Returns `open(path)`, for root-stack screens and for the Settings screen
 * when Profile's drawer embeds it inside the tabs (see the header comment).
 *
 * `path` is the same string you'd give router.push — '/event/5',
 * '/org/3?tab=events'. A path that already names a tab ('/(tabs)/create') is
 * opened as given.
 */
export function useOpenInTabs(): (path: string) => void {
  const router = useRouter();
  const rootState = useRootNavigationState() as unknown as StateLike | undefined;

  return useCallback(
    (path: string) => {
      const tabsRoute = findTabsRoute(rootState?.routes);

      let target = path;
      if (!path.startsWith('/(tabs)')) {
        const tabState = tabsRoute?.state;
        const current = tabState?.routes[tabState.index ?? 0]?.name;
        const group = (STACKED_TAB_GROUPS as readonly string[]).includes(current ?? '')
          ? current
          : FALLBACK_TAB_GROUP;
        // Groups are optional in a path, so '/(tabs)/(profile)/event/5' matches
        // only the Profile tab's copy of event/[id] and still shows as /event/5.
        // Without a group a bare /event/5 here resolves to (explore), the
        // alphabetically first copy.
        target = `/(tabs)/${group}${path}`;
      }

      // Nothing underneath to return to (cold start straight into a deep link
      // to this screen). A replace can't duplicate a navigator that isn't
      // there, and it keeps Back from returning to this screen.
      if (!tabsRoute) router.replace(target as Href);
      // Already inside the tabs: push onto this tab's stack (see header).
      else if (isTabsFocused(rootState)) router.navigate(target as Href);
      else router.dismissTo(target as Href);
    },
    [router, rootState],
  );
}

type StackedTab = 'home' | 'explore' | 'orgs' | 'profile';

/** See useGoToTab. Cast because the public NavigationOptions type omits the flag. */
const POP_TO_EXISTING = { __internal__popToNavigator: true } as unknown as Parameters<
  ReturnType<typeof useRouter>['navigate']
>[1];

/**
 * Returns `goToTab(tab, params?)`, for screens INSIDE the tabs that want a
 * tab's own root screen — what '/(tabs)/profile' or
 * '/(tabs)/explore?interest=…' used to mean.
 *
 * Plain push/navigate/replace no longer do that. The tab's root is now the
 * bottom of a Stack, and a Stack reuses a route only when it is the CURRENT
 * one. So with Profile's stack at [profile, org console], navigating to
 * /(tabs)/profile from Home switches to Profile and then pushes a SECOND
 * profile on top of the console; from inside the Profile tab it stacks one
 * on top of you. Back then walks through both copies.
 *
 * The fix is the `pop` flavour of navigate: switch tab if needed, then pop
 * that tab's stack down to its existing root instead of pushing. expo-router
 * has it but only uses it internally, for deep links into a running app
 * (fork/useLinking.native.js passes `__internal__popToNavigator: true`), so
 * its public NavigationOptions type omits the flag — hence the cast. If a
 * future expo-router drops the flag, this degrades to a plain navigate (an
 * extra copy of the tab root), not a crash.
 */
export function useGoToTab(): (tab: StackedTab, params?: Record<string, string>) => void {
  const router = useRouter();

  return useCallback(
    (tab: StackedTab, params?: Record<string, string>) => {
      const href = { pathname: `/(tabs)/${tab}`, params } as unknown as Href;
      router.navigate(href, POP_TO_EXISTING);
    },
    [router],
  );
}
