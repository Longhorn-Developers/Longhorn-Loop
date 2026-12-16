import ClassicTabBarLayout from '@/app/components/nav/ClassicTabBarLayout';
import { CreateEventProvider } from '@/app/context/CreateEventContext';

// WEB ONLY. iOS and Android go through _layout.tsx, which picks between the
// system glass bar and this same classic bar.
//
// expo-router's NativeTabs does render on web, but as something else
// entirely: a dark text-only pill fixed 24px from the TOP of the page
// (native-tabs.module.css, .navigationMenuRoot), with no icons and colours
// that ignore our theme. It would sit on top of every screen's header. So web
// always gets the JS bar it always had — same icons, same solid surface — over
// the same route tree: one Stack per tab, so the bar stays under pushed
// screens here too. The bar itself lives in ClassicTabBarLayout so the native
// fallback renders the identical thing.
//
// The bar takes its own space, so useTabBarOverlap() is 0 on web and the
// screens' padding is unchanged (no TabBarOverlapProvider: its default is
// "doesn't overlap").
export default function TabsLayout() {
  return (
    <CreateEventProvider>
      <ClassicTabBarLayout />
    </CreateEventProvider>
  );
}
