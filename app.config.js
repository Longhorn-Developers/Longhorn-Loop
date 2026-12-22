// Dynamic layer over app.json — everything static stays there.
//
// It exists for one value: the Google Maps key that react-native-maps needs on
// Android. iOS draws with Apple Maps and needs no key, which is why the app ran
// for months without one. On Android, a MapView rendered without a key crashes
// the whole app (the Maps SDK throws "API key not found"), and Explore opens on
// the map — so a keyless Android build would die on its second tab.
//
// The key comes from the build environment (an EAS environment variable, or
// .env locally), never from the repo: a Maps key in a public repo gets scraped
// and billed. When it is absent the build still succeeds and `extra.androidMaps`
// is false, which app/lib/nativeMaps.ts reads to swap every map for the same
// "no map" fallback web uses. Adding the key later turns maps on with no code
// change — just a rebuild.
module.exports = ({ config }) => {
  const androidMapsKey = process.env.GOOGLE_MAPS_ANDROID_API_KEY?.trim() || null;

  return {
    ...config,
    android: {
      ...config.android,
      ...(androidMapsKey && {
        config: {
          ...config.android?.config,
          googleMaps: { apiKey: androidMapsKey },
        },
      }),
    },
    extra: {
      ...config.extra,
      androidMaps: androidMapsKey != null,
    },
  };
};
