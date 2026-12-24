const { withNativeWind } = require('nativewind/metro');
const { getSentryExpoConfig } = require('@sentry/react-native/metro');

// Expo's default config plus the ids that match an uploaded source map to the
// bundle it came from. Without them Sentry traces stay minified.
// Don't pass includeWebFeedback: false to drop the widget we don't use. The SDK
// still calls it while loading, and the web build dies on
// "buildFeedbackIntegration is not a function".
const config = getSentryExpoConfig(__dirname);

config.transformer = {
  ...config.transformer,
  babelTransformerPath: require.resolve('react-native-svg-transformer'),
};

config.resolver = {
  ...config.resolver,
  assetExts: config.resolver.assetExts.filter((ext) => ext !== 'svg'),
  sourceExts: [...config.resolver.sourceExts, 'svg'],
};

// react-native-maps uses native-only APIs unavailable in web bundler.
// Stub it to an empty module on web; MapViewWrapper.tsx guards with Platform.OS.
const defaultResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (platform === 'web' && moduleName === 'react-native-maps') {
    return { type: 'empty' };
  }
  if (defaultResolveRequest) {
    return defaultResolveRequest(context, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = withNativeWind(config, { input: './app/globals.css' });
