import { ChevronRightIcon } from 'lucide-react-native';
import { useMemo } from 'react';
import { Pressable, Text, View } from 'react-native';

import { useMapSession } from '@/src/features/queries';
import { registerIcons } from '@/src/lib/icons';
import { useThemeColors } from '@/src/lib/theme-colors';
import { NavMap, type NavMapCamera, type NavMapPin } from '@/src/navigation/map';
import type { DayRouteStop } from '@/src/repositories/contracts';
import { NEXT_VISIT_MAP_HEIGHT, NEXT_VISIT_ZOOM } from '@/src/utils/next-visit';

registerIcons(ChevronRightIcon);

const NO_LINES = [] as const;

/**
 * Home's map: the next visit and nothing else (the office, 2026-12-21, with
 * Jobber's home screen beside it). One pin on a still map; a tap opens the job.
 *
 * It does not follow the technician, draw the day's route or move at all, and
 * that is what keeps it free. Each tile is a billed request to Google, made
 * through our backend: a still map at one zoom asks for at most six per visit,
 * the same six every time Home opens, so the phone's own image cache answers
 * the second time. The backend stops at a ceiling a day and a month under what
 * Google gives free, past which the pin is drawn on a plain surface.
 *
 * Nothing at all when there is no visit to point at.
 */
export function NextVisitMap({
  stop,
  onOpen,
  className = '',
}: {
  stop: DayRouteStop | null;
  onOpen: (inspectionId: string) => void;
  className?: string;
}) {
  const theme = useThemeColors();
  const session = useMapSession({
    mapType: 'roadmap',
    theme: theme.isDark ? 'dark' : 'light',
    // Traffic is a second layer on every tile and changes by the minute; a
    // pin on a street needs neither.
    traffic: false,
    enabled: Boolean(stop),
  });

  const latitude = stop?.latitude;
  const longitude = stop?.longitude;
  // Held on the two numbers: the day's route is read again every two minutes
  // and hands down a new stop object each time, for the same place.
  const camera = useMemo<NavMapCamera | null>(
    () =>
      latitude === undefined || longitude === undefined
        ? null
        : { center: [latitude, longitude], zoom: NEXT_VISIT_ZOOM, bearingDegrees: 0 },
    [latitude, longitude],
  );
  const pins = useMemo<readonly NavMapPin[]>(
    () => (camera ? [{ at: camera.center, label: 'Next visit', kind: 'TARGET' }] : []),
    [camera],
  );

  if (!stop || !camera) return null;

  return (
    <Pressable
      accessibilityHint="Opens this job"
      accessibilityLabel={`Next visit, ${stop.addressLine1}, ${stop.city}`}
      accessibilityRole="button"
      className={`overflow-hidden rounded-2xl border border-border bg-card active:opacity-80 ${className}`}
      onPress={() => onOpen(stop.inspectionId)}
    >
      <View importantForAccessibility="no-hide-descendants" pointerEvents="none">
        <View style={{ height: NEXT_VISIT_MAP_HEIGHT }}>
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
        </View>
        <View className="flex-row items-center gap-3 px-4 py-3">
          <View className="min-w-0 flex-1">
            <Text className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Next visit
            </Text>
            <Text className="mt-0.5 text-base font-semibold text-foreground" numberOfLines={1}>
              {stop.addressLine1}
            </Text>
            <Text className="text-xs text-muted-foreground" numberOfLines={1}>
              {stop.city}
            </Text>
          </View>
          <ChevronRightIcon className="text-muted-foreground" size={18} />
        </View>
      </View>
    </Pressable>
  );
}
