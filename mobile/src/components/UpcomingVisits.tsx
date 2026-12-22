import { ChevronRightIcon } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  Text,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';

import { InspectionUrgencyBadge, useInspectionUrgency } from '@/src/components/InspectionUrgencyBadge';
import { NextVisitMap } from '@/src/components/NextVisitMap';
import type { Inspection } from '@/src/domain/models';
import { registerIcons } from '@/src/lib/icons';
import type { TechnicianDayRoute } from '@/src/repositories/contracts';
import { settledCard, visitPlace } from '@/src/utils/next-visit';
import { formatVisitDateAndWindow, formatVisitDay } from '@/src/utils/visit-window';

registerIcons(ChevronRightIcon);

/** Home's own side margin, which the first and last card keep. */
const SIDE = 20;
const GAP = 10;
/** How much of the next card shows, so it is plain there is one to swipe to. */
const PEEK = 28;

function visitDay(visit: Inspection) {
  const date = formatVisitDay(visit.scheduledAt, { weekday: 'short', month: 'short', day: 'numeric' });
  return formatVisitDateAndWindow(visit, date);
}

/** One visit's card. Its own component so the urgency hook, which ticks on the minute, redraws one card. */
function VisitCard({
  visit,
  width,
  position,
  onOpen,
}: {
  visit: Inspection;
  width: number;
  /** "2 of 5", or nothing for a single visit. */
  position: string | null;
  onOpen: (id: string) => void;
}) {
  const urgency = useInspectionUrgency(visit);
  const started = visit.status === 'IN_PROGRESS';
  return (
    <Pressable
      accessibilityHint="Opens this job"
      accessibilityLabel={[
        visit.property.address,
        visit.unitName ?? 'Entire property',
        started ? 'In progress' : visitDay(visit),
        urgency?.spoken ?? '',
        position ?? '',
      ]
        .filter(Boolean)
        .join(', ')}
      accessibilityRole="button"
      className="rounded-2xl border border-border bg-card p-4 active:opacity-70"
      onPress={() => onOpen(visit.id)}
      style={{ width }}
    >
      <View importantForAccessibility="no-hide-descendants" className="flex-row items-center gap-3">
        <View
          className={`h-10 w-1 rounded-full ${urgency?.overdue ? 'bg-destructive' : started ? 'bg-chart-2' : 'bg-primary'}`}
        />
        <View className="min-w-0 flex-1">
          <Text numberOfLines={1} className="text-base font-semibold text-foreground">
            {visit.property.address}
          </Text>
          <Text numberOfLines={1} className="mt-0.5 text-xs text-muted-foreground">
            {visit.unitName ?? 'Entire property'} · {started ? 'In progress' : visitDay(visit)}
          </Text>
          {urgency || position ? (
            <View className="mt-1.5 flex-row items-center gap-2">
              {urgency ? <InspectionUrgencyBadge inspection={visit} /> : null}
              {position ? <Text className="text-xs text-muted-foreground">{position}</Text> : null}
            </View>
          ) : null}
        </View>
        <ChevronRightIcon size={18} className="text-muted-foreground" />
      </View>
    </Pressable>
  );
}

/**
 * Upcoming on Home: the map, and under it the visits as cards to swipe
 * through, the map moving to each one as it comes to rest (the office,
 * 2026-12-21: "swipe to right if there is multiple visit? then the map
 * responses to it? that is the behavior in jobber").
 *
 * The map moves when a swipe has settled, not while cards are passing: every
 * visit it stops on is up to six billed map tiles, and a flick across ten
 * cards should fetch one map, not ten.
 */
export function UpcomingVisits({
  visits,
  route,
  onOpen,
}: {
  visits: readonly Inspection[];
  /** The day's route, which places a visit when its own job does not say where it is. */
  route?: Pick<TechnicianDayRoute, 'stops'> | null;
  onOpen: (inspectionId: string) => void;
}) {
  const { width: screen } = useWindowDimensions();
  const many = visits.length > 1;
  const cardWidth = Math.max(200, screen - SIDE * 2 - (many ? PEEK : 0));
  const interval = cardWidth + GAP;

  // By id, not by position: the list is read again on a timer, and a job that
  // is started or finished meanwhile must not move the map to its neighbour.
  const [chosenId, setChosenId] = useState<string | null>(null);
  const chosen = visits.find((visit) => visit.id === chosenId) ?? visits[0] ?? null;
  const chosenIndex = chosen ? visits.indexOf(chosen) : 0;

  const list = useRef<FlatList<Inspection>>(null);
  // When the list changes under the cards, bring the chosen one back under the map.
  const ids = useMemo(() => visits.map((visit) => visit.id).join(' '), [visits]);
  useEffect(() => {
    list.current?.scrollToOffset({ offset: chosenIndex * interval, animated: false });
    // Only when the list itself or the card size changes; a swipe sets the offset itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, interval]);

  const onSettled = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const index = settledCard(event.nativeEvent.contentOffset.x, interval, visits.length);
      setChosenId(visits[index]?.id ?? null);
    },
    [interval, visits],
  );

  if (!chosen) return null;

  return (
    <View>
      <NextVisitMap
        className="mx-5"
        label={chosen.property.address}
        onOpen={() => onOpen(chosen.id)}
        place={visitPlace(chosen, route)}
      />
      <FlatList
        ref={list}
        className="mt-3"
        contentContainerStyle={{ paddingHorizontal: SIDE }}
        data={visits as Inspection[]}
        decelerationRate="fast"
        getItemLayout={(_, index) => ({ length: interval, offset: interval * index, index })}
        horizontal
        ItemSeparatorComponent={() => <View style={{ width: GAP }} />}
        keyExtractor={(visit) => visit.id}
        onMomentumScrollEnd={onSettled}
        // A slow drag let go of with no fling ends here and has no momentum.
        onScrollEndDrag={(event) => {
          if (!event.nativeEvent.velocity?.x) onSettled(event);
        }}
        renderItem={({ item, index }) => (
          <VisitCard
            onOpen={onOpen}
            position={many ? `${index + 1} of ${visits.length}` : null}
            visit={item}
            width={cardWidth}
          />
        )}
        showsHorizontalScrollIndicator={false}
        snapToAlignment="start"
        snapToInterval={interval}
      />
    </View>
  );
}
