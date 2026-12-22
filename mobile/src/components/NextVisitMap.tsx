import { useMemo } from 'react';
import { Pressable, Text, View } from 'react-native';

import { useMapSession } from '@/src/features/queries';
import { useThemeColors } from '@/src/lib/theme-colors';
import { NavMap, type NavMapCamera, type NavMapPin } from '@/src/navigation/map';
import { NEXT_VISIT_MAP_HEIGHT, NEXT_VISIT_ZOOM, type VisitPlace } from '@/src/utils/next-visit';

const NO_LINES = [] as const;

/**
 * Home's map: one visit and nothing else (the office, 2026-12-21, with
 * Jobber's home screen beside it). One pin on a still map, on whichever visit
 * the cards under it are showing; a tap opens that job.
 *
 * It does not follow the technician, draw the day's route or move under a
 * finger, and that is what keeps it free. Each tile is a billed request to
 * Google, made through our backend: a still map at one zoom asks for at most
 * six per visit, the same six every time, so the phone's own image cache
 * answers the second time. The backend stops at a ceiling a day and a month
 * under what Google gives free, past which the pin is drawn on a plain surface.
 *
 * A visit whose property has no place on a map keeps the map's room and says
 * so, so the cards under it do not jump as they are swiped.
 */
export function NextVisitMap({
  place,
  label,
  onOpen,
  className = '',
}: {
  place: VisitPlace | null;
  /** Read out with the map: the visit's address. */
  label: string;
  onOpen: () => void;
  className?: string;
}) {
  const theme = useThemeColors();
  const session = useMapSession({
    mapType: 'roadmap',
    theme: theme.isDark ? 'dark' : 'light',
    // Traffic is a second layer on every tile and changes by the minute; a
    // pin on a street needs neither.
    traffic: false,
    enabled: Boolean(place),
  });

  const latitude = place?.latitude;
  const longitude = place?.longitude;
  // Held on the two numbers: Home reads its lists again on a timer and hands
  // down a new object each time, for the same place.
  const camera = useMemo<NavMapCamera | null>(
    () =>
      latitude === undefined || longitude === undefined
        ? null
        : { center: [latitude, longitude], zoom: NEXT_VISIT_ZOOM, bearingDegrees: 0 },
    [latitude, longitude],
  );
  const pins = useMemo<readonly NavMapPin[]>(
    () => (camera ? [{ at: camera.center, label: '', kind: 'TARGET' }] : []),
    [camera],
  );

  return (
    <Pressable
      accessibilityHint="Opens this job"
      accessibilityLabel={camera ? `Map of ${label}` : `${label}, not on the map yet`}
      accessibilityRole="button"
      className={`overflow-hidden rounded-2xl border border-border bg-muted active:opacity-80 ${className}`}
      onPress={onOpen}
      style={{ height: NEXT_VISIT_MAP_HEIGHT }}
    >
      <View importantForAccessibility="no-hide-descendants" pointerEvents="none" style={{ flex: 1 }}>
        {camera ? (
          <NavMap
            attribution={session.data?.attribution ?? null}
            camera={camera}
            lines={NO_LINES}
            pins={pins}
            puck={null}
            tileHeaders={session.data?.tileHeaders}
            tileOverscan={0}
            tileUrlTemplate={session.data?.tileUrlTemplate ?? null}
          />
        ) : (
          <View className="flex-1 items-center justify-center px-6">
            <Text className="text-center text-sm text-muted-foreground">
              This address is not on the map yet.
            </Text>
          </View>
        )}
      </View>
    </Pressable>
  );
}
