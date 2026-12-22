import { useThemeColors } from '@/app/lib/themeColors';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

/**
 * Stands in for a native map on an Android build that has no Google Maps key
 * (see app/lib/nativeMaps.ts) — the same message the web fallbacks show.
 */
export default function MapUnavailable() {
  const colors = useThemeColors();
  return (
    <View style={styles.center}>
      <Text style={[styles.text, { color: colors.inkMuted }]}>
        Map view isn&apos;t available on this device yet.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40 },
  text: { fontSize: 15, textAlign: 'center', lineHeight: 22 },
});
