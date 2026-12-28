import { useIsFocused } from '@react-navigation/native';
import { ChevronRightIcon, TimerIcon } from 'lucide-react-native';
import { Pressable, Text, View } from 'react-native';

import type { Inspection } from '@/src/domain/models';
import { useSecondNow } from '@/src/features/useSecondNow';
import { registerIcons } from '@/src/lib/icons';
import { formatTimer } from '@/src/utils/job-clock';
import { visitIsPaused, workedMs } from '@/src/utils/work-order-visit';

registerIcons(ChevronRightIcon, TimerIcon);

/**
 * The visit that is running, at the top of Home (the office, 2026-12-28: "once
 * start visiting, i can leave the visit. is there a way we can see the ongoing
 * in home page?"). A started visit can be walked away from; this is the way
 * back to it, with its clock, where it cannot be missed. It was a "Continue
 * job" list far down the screen.
 *
 * Read from the list Home already has: nothing more is asked of the server.
 */
export function OngoingVisits({ visits, onOpen }: { visits: readonly Inspection[]; onOpen: (inspectionId: string) => void }) {
  const focused = useIsFocused();
  const ticking = visits.some((visit) => visit.startedAt && !visitIsPaused(visit.pauses));
  // A paused clock stands still, and so does a screen nobody is looking at.
  const now = useSecondNow(focused && ticking);
  if (!visits.length) return null;
  return (
    <View className="mt-3 gap-2 px-5">
      {visits.map((visit) => {
        const paused = visitIsPaused(visit.pauses);
        const worked = workedMs(visit, now);
        const state = worked === null ? 'In progress' : paused ? `Paused at ${formatTimer(worked)}` : formatTimer(worked);
        return (
          <Pressable
            accessibilityHint="Opens the visit"
            accessibilityLabel={`Ongoing visit, ${visit.property.address}, ${state}`}
            accessibilityRole="button"
            className="min-h-16 flex-row items-center gap-3 rounded-2xl border border-primary/40 bg-primary/10 px-4 py-3 active:opacity-70"
            key={visit.id}
            onPress={() => onOpen(visit.id)}
          >
            <View className="h-10 w-10 items-center justify-center rounded-xl bg-primary/20">
              <TimerIcon size={20} className="text-primary" />
            </View>
            <View className="min-w-0 flex-1" importantForAccessibility="no-hide-descendants">
              <Text className="text-[11px] font-semibold uppercase tracking-wide text-primary">Ongoing visit</Text>
              <Text className="text-base font-semibold text-foreground" numberOfLines={1}>
                {visit.property.address}
                {visit.unitName ? ` · ${visit.unitName}` : ''}
              </Text>
              <Text className="text-sm text-muted-foreground">{state} · tap to go back to it</Text>
            </View>
            <ChevronRightIcon size={18} className="text-primary" />
          </Pressable>
        );
      })}
    </View>
  );
}
