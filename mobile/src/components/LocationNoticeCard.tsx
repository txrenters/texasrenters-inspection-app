import { isWithinOfficeHours } from '@texasrenters/shared';
import * as Location from 'expo-location';
import { CircleDotDashedIcon, MapPinOffIcon } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { AppState, Linking, Platform, Text, View } from 'react-native';

import { Button } from '@/src/components/ui';
import { registerIcons } from '@/src/lib/icons';
import { locationNotice, readingFrom, type LocationReading } from '@/src/location/location-notice';

registerIcons(CircleDotDashedIcon, MapPinOffIcon);

/**
 * Reads the phone's own answers: no prompt, no network, no satellites. The
 * last known position is what the OS already holds, so it costs nothing.
 */
async function readLocation(): Promise<LocationReading | null> {
  const permission = await Location.getForegroundPermissionsAsync().catch(() => null);
  if (!permission) return null;
  const position =
    permission.granted && Platform.OS === 'ios'
      ? await Location.getLastKnownPositionAsync().catch(() => null)
      : null;
  return readingFrom(permission, position, Platform.OS);
}

/**
 * Read again every minute while the Home screen is open in office hours, and
 * whenever the app comes back to the screen -- which is how the technician
 * returns from Settings, so the notice goes the moment the switch is changed.
 */
function useLocationReading(now: Date) {
  const inHours = isWithinOfficeHours(now);
  const minute = Math.floor(now.getTime() / 60_000);
  const [reading, setReading] = useState<LocationReading | null>(null);

  useEffect(() => {
    if (!inHours) return;
    let live = true;
    const read = () =>
      void readLocation().then((next) => {
        if (live) setReading(next);
      });
    read();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') read();
    });
    return () => {
      live = false;
      subscription.remove();
    };
  }, [inHours, minute]);

  return reading;
}

/** Under the greeting on Home: says when the office cannot see this phone, and where to change it. */
export function LocationNoticeCard({ now, className = '' }: { now: Date; className?: string }) {
  const reading = useLocationReading(now);
  const notice = locationNotice(reading, now.getTime());
  if (!notice) return null;

  const off = notice.kind === 'LOCATION_OFF';
  return (
    <View
      accessibilityRole="alert"
      className={`gap-3 rounded-2xl border p-4 ${off ? 'border-destructive/20 bg-destructive/10' : 'border-chart-4/25 bg-chart-4/10'} ${className}`}
    >
      <View className="flex-row items-start gap-3">
        <View
          className={`h-10 w-10 items-center justify-center rounded-xl ${off ? 'bg-destructive/15' : 'bg-chart-4/20'}`}
          importantForAccessibility="no-hide-descendants"
        >
          {off ? (
            <MapPinOffIcon className="text-destructive" size={20} />
          ) : (
            <CircleDotDashedIcon className="text-chart-4" size={20} />
          )}
        </View>
        <View className="min-w-0 flex-1">
          <Text className="text-base font-semibold text-foreground">{notice.title}</Text>
          <Text className="mt-1 text-sm leading-relaxed text-foreground">{notice.body}</Text>
        </View>
      </View>
      <Button
        accessibilityHint="Opens this app's page in the phone's Settings"
        label="Open Settings"
        onPress={() => void Linking.openSettings()}
      />
      <Text className="text-xs text-muted-foreground">{notice.footer}</Text>
    </View>
  );
}
