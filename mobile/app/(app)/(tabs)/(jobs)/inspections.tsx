import { useEffect, useMemo, useRef, useState } from 'react';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { CalendarDaysIcon, SearchIcon } from 'lucide-react-native';
import { ActivityIndicator, Platform, Pressable, RefreshControl, SectionList, Text, TextInput, View } from 'react-native';

import { DayStrip } from '@/src/components/DayStrip';
import { JobRow } from '@/src/components/JobRow';
import { MonthCalendarSheet } from '@/src/components/MonthCalendarSheet';
import { DayTasks } from '@/src/components/TaskRow';
import { SegmentedControl } from '@/src/components/ui';
import { InspectionListSkeleton } from '@/src/components/ui/Skeleton';
import type { Inspection } from '@/src/domain/models';
import {
  useInspectionPages,
  useJobDays,
  usePrefetchInspectionPages,
  useTechnicianTasks,
} from '@/src/features/queries';
import { useDebounced } from '@/src/features/useDebounced';
import { useLocalNow } from '@/src/features/useLocalNow';
import { usePullToRefresh } from '@/src/features/usePullToRefresh';
import { registerIcons } from '@/src/lib/icons';
import { useThemeColors } from '@/src/lib/theme-colors';
import type { InspectionListFilters, InspectionPage } from '@/src/repositories/contracts';
import { FIELD_ACTIVE_STATUSES, SUBMITTED_STATUSES } from '@/src/utils/inspection-status';
import { addDays, dayHeading, dayRange, texasToday, type JobDay } from '@/src/utils/job-day';
import { historySections, scheduleSections, searchSections, type JobSection } from '@/src/utils/job-sections';

registerIcons(CalendarDaysIcon, SearchIcon);

/**
 * The Jobs tab: a day at a time, and a History of finished work.
 *
 * It was a list of every job ever assigned behind six status chips, opening on
 * "All" with the oldest first -- so a job left open weeks ago sat above this
 * morning's round. The office asked for a calendar (2026-10-07): the schedule
 * shows one day, today unless another is picked, with anything still open from
 * earlier days at the top of today; History shows submitted and completed work,
 * newest first, on the same calendar.
 *
 * And a search of its own, in the bar above the list (Moses, 2026-10-13: "I
 * need it to reflect my addresses for today at the very top rather than having
 * to keep scrolling down the list looking for it"). Today's still-open jobs from
 * earlier days come first by the office's choice, so on a busy morning the day's
 * own round sat below eleven of them. Typing an address shows every match,
 * today's first -- the same search as the Search tab, which he had not found
 * in its button beside the tab bar.
 *
 * And the day's tasks, above its jobs (2026-12-08): what the office made on
 * the Schedule that is not a visit -- "bring the tall ladder". They are on the
 * schedule only, for the day chosen; a day with none shows nothing for them.
 */

/** Typing pause before the search reaches the server; the Search tab's. */
const SEARCH_DEBOUNCE_MS = 300;
/** A search is short and wanted whole. */
const SEARCH_PAGE = 50;

type JobsView = 'schedule' | 'history';

const VIEWS = [
  { value: 'schedule', label: 'Schedule' },
  { value: 'history', label: 'History' },
] as const;

/** How far the schedule's strip reaches either side of where it is anchored. */
const SCHEDULE_DAYS_BEFORE = 14;
const SCHEDULE_DAYS_AFTER = 30;
/** History's strip: the last six-odd weeks, ending today. */
const HISTORY_STRIP_DAYS = 45;

/** The still-open list asks for more per page: it is short and wanted whole. */
const LONG_PAGE = 50;

const rowsOf = (data: { pages: InspectionPage[] } | undefined): Inspection[] =>
  data?.pages.flatMap((page) => page.items) ?? [];

export default function JobsScreen() {
  const theme = useThemeColors();
  const now = useLocalNow();
  const today = useMemo(() => texasToday(now), [now]);
  const params = useLocalSearchParams<{ day?: string }>();

  const [view, setView] = useState<JobsView>('schedule');
  const [day, setDay] = useState<JobDay>(today);
  const [scheduleAnchor, setScheduleAnchor] = useState<JobDay>(today);
  /** History's chosen day; null is every date. */
  const [historyDay, setHistoryDay] = useState<JobDay | null>(null);
  const [historyEnd, setHistoryEnd] = useState<JobDay>(today);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [search, setSearch] = useState('');
  const query = useDebounced(search.trim(), SEARCH_DEBOUNCE_MS);
  /** Typing at all: the list is the search's from the first key, not the day's. */
  const searching = search.trim().length > 0;
  const searchPending = search.trim() !== query;

  // Home's "See all" opens today's schedule, wherever the list was left.
  useEffect(() => {
    if (params.day !== 'today') return;
    setView('schedule');
    setDay(today);
    setScheduleAnchor(today);
    router.setParams({ day: undefined });
  }, [params.day, today]);

  // Midnight while the app is open: a list that was on today follows today.
  const lastToday = useRef(today);
  useEffect(() => {
    const previous = lastToday.current;
    if (previous === today) return;
    lastToday.current = today;
    setDay((current) => (current === previous ? today : current));
    setScheduleAnchor((current) => (current === previous ? today : current));
    setHistoryEnd((current) => (current === previous ? today : current));
  }, [today]);

  const stripDays = useMemo(
    () =>
      view === 'schedule'
        ? dayRange(
            addDays(scheduleAnchor, -SCHEDULE_DAYS_BEFORE),
            addDays(scheduleAnchor, SCHEDULE_DAYS_AFTER),
          )
        : dayRange(addDays(historyEnd, -(HISTORY_STRIP_DAYS - 1)), historyEnd),
    [view, scheduleAnchor, historyEnd],
  );
  const stripStatuses = view === 'history' ? SUBMITTED_STATUSES : undefined;
  const dayCounts = useJobDays({
    from: stripDays[0]!,
    to: stripDays[stripDays.length - 1]!,
    statuses: stripStatuses,
  });
  const counts = useMemo(
    () => new Map((dayCounts.data ?? []).map((count) => [count.day, count])),
    [dayCounts.data],
  );

  const historyAll: InspectionListFilters = { statuses: SUBMITTED_STATUSES, order: 'recent' };
  const mainFilters: InspectionListFilters =
    view === 'schedule'
      ? { scheduledOn: day }
      : historyDay
        ? { ...historyAll, scheduledOn: historyDay }
        : historyAll;
  // Never the last answer across days: yesterday's jobs under today's heading
  // would be wrong. The neighbouring days are prefetched instead, so a day
  // still opens at once.
  const main = useInspectionPages(mainFilters, { keepPrevious: false });
  const stillOpenWanted = view === 'schedule' && day === today;
  const stillOpen = useInspectionPages(
    { statuses: FIELD_ACTIVE_STATUSES, scheduledBefore: today, pageSize: LONG_PAGE },
    { enabled: stillOpenWanted },
  );

  // Every job he was ever assigned, matched on every word -- street, unit,
  // city, ZIP, Jobber title, kind, status -- as the Search tab asks. Kept while
  // typing so results do not blank between keys.
  const results = useInspectionPages(
    { search: query, order: 'recent', pageSize: SEARCH_PAGE },
    { keepPrevious: true, enabled: query.length > 0 },
  );

  // The chosen day's tasks. Asked only while the schedule is what is on screen.
  const tasks = useTechnicianTasks(day, { enabled: view === 'schedule' });
  const dayTasks = view === 'schedule' ? (tasks.data?.tasks ?? []) : [];

  const prefetch = usePrefetchInspectionPages();
  useEffect(() => {
    if (view !== 'schedule') return;
    void prefetch({ scheduledOn: addDays(day, 1) });
    void prefetch({ scheduledOn: addDays(day, -1) });
  }, [day, view, prefetch]);
  useEffect(() => {
    // History's first page, before anyone switches to it.
    void prefetch({ statuses: SUBMITTED_STATUSES, order: 'recent' });
  }, [prefetch]);

  const pull = usePullToRefresh([
    main.refetch,
    dayCounts.refetch,
    async () => {
      if (view === 'schedule') await tasks.refetch();
    },
    async () => {
      if (stillOpenWanted) await stillOpen.refetch();
    },
  ]);

  const rows = useMemo(() => rowsOf(main.data), [main.data]);
  const stillOpenRows = useMemo(
    () => (stillOpenWanted ? rowsOf(stillOpen.data) : []),
    [stillOpenWanted, stillOpen.data],
  );
  const found = useMemo(() => rowsOf(results.data), [results.data]);
  const sections: JobSection[] = useMemo(
    () =>
      searching
        ? query
          ? searchSections(found, today)
          : []
        : view === 'history'
          ? historySections(rows, today)
          : scheduleSections({ day, today, rows, stillOpen: stillOpenRows }),
    [searching, query, found, view, rows, today, day, stillOpenRows],
  );
  const foundTotal = results.data?.pages[0]?.total ?? 0;
  /** Whichever list is on screen, for paging. */
  const paged = searching ? results : main;

  const total = main.data?.pages[0]?.total ?? 0;
  const chosenDay = view === 'schedule' ? day : historyDay;
  const pickDay = (picked: JobDay) => {
    setCalendarOpen(false);
    if (view === 'schedule') {
      setDay(picked);
      // A day off the strip moves the strip to it; one on it leaves it be.
      if (!stripDays.includes(picked)) setScheduleAnchor(picked);
      return;
    }
    setHistoryDay(picked);
    if (!stripDays.includes(picked)) setHistoryEnd(addDays(picked, 7) > today ? today : addDays(picked, 7));
  };
  const goToday = () => {
    setDay(today);
    setScheduleAnchor(today);
  };

  const heading =
    view === 'schedule'
      ? `${dayHeading(day, today)}${main.data ? ` · ${total} job${total === 1 ? '' : 's'}` : ''}`
      : `${historyDay ? dayHeading(historyDay, today) : 'All dates'}${
          main.data ? ` · ${total} finished` : ''
        }`;

  return (
    <>
      <Stack.Screen
        options={{
          // The bar's own field, as the Search tab's: on iOS it sits under the
          // large title, always shown, so it is the first thing on the screen.
          headerSearchBarOptions: {
            placeholder: 'Search address or job',
            autoCapitalize: 'none',
            hideWhenScrolling: false,
            onChangeText: (event) => setSearch(event.nativeEvent.text),
            onCancelButtonPress: () => setSearch(''),
          },
        }}
      />
      <SectionList
        className="flex-1 bg-background"
        // The list is the screen, so the large title collapses into the bar as
        // it scrolls and the rows pass under the glass.
        contentInsetAdjustmentBehavior="automatic"
        sections={sections}
        keyExtractor={(item, index) => `${item.id}:${index}`}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ paddingBottom: 24 }}
        showsVerticalScrollIndicator={false}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        // Half a screen of runway, so the next page is usually in hand before
        // the technician reaches the bottom.
        onEndReachedThreshold={0.5}
        onEndReached={() => {
          // Guarded: this fires repeatedly near the end, and an unguarded call
          // would queue duplicate requests for the same page.
          if (paged.hasNextPage && !paged.isFetchingNextPage) void paged.fetchNextPage();
        }}
        ListFooterComponent={
          paged.isFetchingNextPage ? (
            <View className="py-6">
              <ActivityIndicator color={theme.primary} />
            </View>
          ) : null
        }
        refreshControl={
          <RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={theme.primary} />
        }
        ListHeaderComponent={
          searching ? (
            <View>
              <JobSearchField search={search} onChange={setSearch} />
              {query && results.data ? (
                <Text accessibilityRole="header" className="mt-3 px-5 text-lg font-semibold text-foreground">
                  {foundTotal} found
                </Text>
              ) : null}
            </View>
          ) : (
            <View>
              <JobSearchField search={search} onChange={setSearch} />
              <View className="mt-2">
                <SegmentedControl
                  accessibilityLabel="Which jobs to show"
                  options={VIEWS}
                  value={view}
                  onChange={setView}
                />
              </View>
              <View className="mt-4">
                <DayStrip
                  // Remounted per view and anchor, so it opens on the chosen day
                  // rather than wherever the last strip was scrolled.
                  key={`${view}:${view === 'schedule' ? scheduleAnchor : historyEnd}`}
                  counts={counts}
                  days={stripDays}
                  selected={chosenDay}
                  today={today}
                  onSelect={(picked) =>
                    view === 'schedule'
                      ? setDay(picked)
                      : // Tapping the chosen day again goes back to every date.
                        setHistoryDay((current) => (current === picked ? null : picked))
                  }
                />
              </View>

              <View className="mt-4 flex-row items-center justify-between gap-2 px-5 pb-2">
                <Text
                  accessibilityRole="header"
                  className="min-w-0 flex-1 text-lg font-semibold text-foreground"
                  numberOfLines={1}
                >
                  {heading}
                </Text>
                <View className="flex-row items-center gap-1">
                  {view === 'schedule' && day !== today ? (
                    <Pressable
                      accessibilityLabel="Go to today"
                      accessibilityRole="button"
                      className="min-h-11 justify-center px-2 active:opacity-60"
                      onPress={goToday}
                    >
                      <Text className="text-sm font-semibold text-primary">Today</Text>
                    </Pressable>
                  ) : null}
                  {view === 'history' && historyDay ? (
                    <Pressable
                      accessibilityLabel="Show every date"
                      accessibilityRole="button"
                      className="min-h-11 justify-center px-2 active:opacity-60"
                      onPress={() => setHistoryDay(null)}
                    >
                      <Text className="text-sm font-semibold text-primary">All dates</Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    accessibilityLabel="Pick a day from the calendar"
                    accessibilityRole="button"
                    className="h-11 w-11 items-center justify-center rounded-xl active:opacity-60"
                    onPress={() => setCalendarOpen(true)}
                  >
                    <CalendarDaysIcon size={22} className="text-primary" />
                  </Pressable>
                </View>
              </View>

              {main.isError ? (
                <View className="mx-5 mb-3 rounded-xl border border-destructive/20 bg-destructive/10 p-3">
                  <Text className="text-sm text-destructive">
                    {main.error instanceof Error ? main.error.message : 'Could not load jobs.'}
                  </Text>
                </View>
              ) : null}
              <DayTasks tasks={dayTasks} />
            </View>
          )
        }
        renderSectionHeader={({ section }) =>
          // The day's own jobs go without a heading in the schedule: the row of
          // controls above already names the day. Every other group keeps its
          // title -- above all the still-open one, which without it reads as
          // today's work.
          searching || view === 'history' || section.key !== day ? (
            <Text
              accessibilityRole="header"
              className={`mb-2 mt-3 px-5 text-sm font-semibold ${
                section.key === 'still-open' ? 'text-chart-4' : 'text-muted-foreground'
              }`}
            >
              {section.title} · {section.data.length}
            </Text>
          ) : null
        }
        renderItem={({ item, section }) => <JobRow item={item} showDay={section.showDay} />}
        ListEmptyComponent={
          searching ? (
            results.isLoading || searchPending ? (
              <InspectionListSkeleton rows={3} />
            ) : (
              <View className="items-center gap-1 px-8 py-16">
                <Text className="text-center text-base font-semibold text-foreground">No jobs match “{query}”</Text>
                <Text className="text-center text-sm text-muted-foreground">
                  Check the spelling, or try fewer words: a street name is enough.
                </Text>
              </View>
            )
          ) : main.isLoading ? (
            <InspectionListSkeleton rows={3} />
          ) : dayTasks.length ? null : (
            // Only with no tasks either: a day of tasks and no visits is not an empty day.
            <EmptyJobs
              view={view}
              heading={view === 'schedule' ? dayHeading(day, today) : historyDay ? dayHeading(historyDay, today) : null}
            />
          )
        }
      />
      <MonthCalendarSheet
        visible={calendarOpen}
        selected={chosenDay}
        today={today}
        statuses={stripStatuses}
        latest={view === 'history' ? today : undefined}
        onSelect={pickDay}
        onClose={() => setCalendarOpen(false)}
      />
    </>
  );
}

/**
 * The field for the web build, which has no native bar to hold one; on a
 * phone the search is the bar's own (`headerSearchBarOptions`).
 */
function JobSearchField({ search, onChange }: { search: string; onChange: (text: string) => void }) {
  const theme = useThemeColors();
  if (Platform.OS !== 'web') return null;
  return (
    <View className="mx-5 mt-3 flex-row items-center gap-3 rounded-xl bg-card px-4 py-2.5">
      <SearchIcon size={18} className="text-muted-foreground" />
      <TextInput
        accessibilityLabel="Search address or job"
        className="flex-1 text-base text-foreground"
        placeholder="Search address or job"
        placeholderTextColor={theme.mutedForeground}
        value={search}
        onChangeText={onChange}
      />
    </View>
  );
}

/** "On Thu, Oct 9", or "today"/"tomorrow"/"yesterday" as a person would say it. */
function onDay(heading: string) {
  return ['Today', 'Tomorrow', 'Yesterday'].includes(heading) ? heading.toLowerCase() : `on ${heading}`;
}

function EmptyJobs({ view, heading }: { view: JobsView; heading: string | null }) {
  const [title, detail] =
    view === 'schedule'
      ? [
          heading === 'Today' ? 'Nothing scheduled today' : `No jobs ${onDay(heading ?? '')}`,
          'Pick another day above, or open the calendar.',
        ]
      : [
          heading ? `Nothing finished ${onDay(heading)}` : 'No finished jobs yet',
          heading ? 'Pick another day, or show every date.' : 'Jobs you submit appear here.',
        ];
  return (
    <View className="items-center gap-1 px-8 py-16">
      <Text className="text-center text-base font-semibold text-foreground">{title}</Text>
      <Text className="text-center text-sm text-muted-foreground">{detail}</Text>
    </View>
  );
}
