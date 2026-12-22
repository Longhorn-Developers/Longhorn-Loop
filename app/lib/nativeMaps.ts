import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';

/**
 * Whether this build can draw a react-native-maps MapView.
 *
 * - iOS: always — Apple Maps needs no key.
 * - Android: only when the build was given a Google Maps key (see
 *   app.config.js). Rendering a MapView without one crashes the app, so
 *   callers must check this rather than letting the map try. Expo Go ships its
 *   own key, so maps work there regardless.
 * - Web: never; the .web.tsx siblings already render a fallback.
 *
 * A build-time constant, so a module-level value rather than a hook.
 */
export const NATIVE_MAPS_AVAILABLE: boolean =
  Platform.OS === 'ios' ||
  (Platform.OS === 'android' &&
    (Constants.executionEnvironment === ExecutionEnvironment.StoreClient ||
      Constants.expoConfig?.extra?.androidMaps === true));
