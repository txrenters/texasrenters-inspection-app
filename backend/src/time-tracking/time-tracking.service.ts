import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InspectionStatus as VisitStatus, TimeSegmentCategory, TimeSegmentSource } from '@prisma/client';
import type { InspectionStatus, InspectionType, Prisma, TimeStopPlaceKind } from '@prisma/client';
import {
  MAX_USEFUL_ACCURACY_M,
  type DayFence,
  type JobAutoLabor,
  type JobAutoLaborRow,
  type DayReading,
  type SegmentFix,
  type TimesheetWeek,
  computeDayLedger,
  defaultCircleOn,
  withoutIntervals,
} from '@texasrenters/shared';

import { propertyPosition } from '../admin/property-position';
import { type AuthenticatedUser, auditActor } from '../common/auth';
import { businessDate, businessDayBounds, businessDayFromQuery, businessInstant, businessWeekOf } from '../common/business-day';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { JobberDayService } from '../integrations/jobber/jobber-day.service';
import type { JobberDayPlace } from '../integrations/jobber/jobber-map-work';

/** One technician's row on a timesheet: the totals payroll reads. */
export interface TimesheetTotal {
  technicianId: string;
  technician: string;
  /** Inside the circle of a property they had a visit at that day. */
  onsiteSeconds: number;
  /** On the move between places, with positions arriving: the drive, and waits too short to be a stop. */
  drivingSeconds: number;
  /**
   * The phone sent nothing for over five minutes between two places, so
   * nobody can say whether they drove or stood still (the office, 2026-12-10).
   * Until then it was in with the drive, and the page called both Driving.
   */
  generalSeconds: number;
  /**
   * Standing still between properties somewhere that is not one -- the
   * hardware store, a supply run, lunch. Its own figure (the office,
   * 2026-10-17).
   */
  stopSeconds: number;
  /** The four together: the working day, with no hole in it. */
  totalSeconds: number;
  /**
   * How much of the total the phone was silent for.
   *
   * Inside the hours, not beside them -- the office decided on 2026-10-06 that
   * a quiet phone does not stop the clock. Reported so that hours which were
   * carried through a silence can be told from hours that were measured.
   */
  quietSeconds: number;
}

/**
 * One technician's time at one property on one day: a single row.
 *
 * However often they walked out to the van and back, the office reads one
 * line per property -- the office, 2026-10-06, about a visit that showed as
 * four rows at one address. The stretches stay separate underneath, because
 * the minutes outside the circle are general time and not this property's;
 * the row is when they first arrived, when they last left, and how long of
 * that they were inside.
 */
export interface TimesheetVisit {
  /** Stable for a technician, a property and a day. */
  key: string;
  technicianId: string;
  technician: string;
  buildingId: string | null;
  /** The first visit booked there that day, which the time is filed under. */
  inspectionId: string | null;
  address: string | null;
  arrivedAt: string;
  leftAt: string;
  /** Inside the circle, added up. Never more than the time between the two above. */
  onsiteSeconds: number;
  quietSeconds: number;
  /** How many times they went in. One is the ordinary answer. */
  stays: number;
  /** What a correction of this row replaces. Sent back as they are. */
  segmentIds: string[];
  /** A person changed some of this; the trail will not take it back. */
  adjusted: boolean;
  /** Some of it was added by hand rather than read from the trail. */
  addedByHand: boolean;
  /**
   * What the technician was there to do: every visit they had at this property
   * that day, so a benefit-package stop that is also an HVAC inspection says
   * both. Empty when no visit matches -- the page says so rather than guessing.
   */
  jobs: TimesheetJob[];
  /**
   * Jobber's visits for them there that day that are not among `jobs`: a work
   * order, a sign, a filter or pest visit, which count as on site since
   * 2026-12-10 and are never inspections here.
   */
  jobber: { title: string | null; jobNumber: string | null; completed: boolean }[];
}

/**
 * A stop away from the properties: where the technician stood still between
 * two of them, and for how long.
 *
 * Only for somebody who may see a technician's position (`technicians:locate`,
 * the key the map and the trail sit behind). Everybody else reads the same
 * figure in the totals without being told where.
 */
export interface TimesheetStop {
  /** The stretch's own id: a stop is one stretch, never merged. */
  key: string;
  technicianId: string;
  technician: string;
  arrivedAt: string;
  leftAt: string;
  durationSeconds: number;
  quietSeconds: number;
  /** Null until it has been looked up, which happens within minutes. */
  place: {
    kind: TimeStopPlaceKind;
    name: string | null;
    address: string | null;
    /**
     * What kind of place a business is, as OpenStreetMap tags it:
     * "shop=hardware", "shop=convenience". Null when not known yet, empty
     * when OpenStreetMap had none. The console puts it in words.
     */
    category: string | null;
  } | null;
  /** For the map. Gone after the retention window, with the trail it came from. */
  latitude: number | null;
  longitude: number | null;
}

/**
 * The time between two places on the day, in order: the drive from one
 * property or stop to the next (the office, 2026-11-04: "we should be able to
 * determine the drive time"), and the silences in it. Read from the stretches
 * the day already stores, so it costs no lookup of any kind.
 *
 * It names its two ends by the keys of the rows they are -- a visit's key or a
 * stop's -- so somebody who may not see where a stop was is told only that
 * there was one, as the totals already say. Both ends the same visit is a
 * technician who stepped out of the circle and came back.
 */
export interface TimesheetDrive {
  /** The stretch's own id. */
  key: string;
  technicianId: string;
  technician: string;
  startedAt: string;
  endedAt: string;
  durationSeconds: number;
  quietSeconds: number;
  /**
   * `DRIVING` on the move; `GENERAL` while the phone was silent. A row read
   * before the two were split is `DRIVING` with its silence in `quietSeconds`.
   */
  kind: 'DRIVING' | 'GENERAL';
  /** Along the drive, or straight across the silence. Null on a row read before 2026-12-10. */
  distanceMeters: number | null;
  /** The row they left. Null only for a corrected day that starts on the road. */
  fromKey: string | null;
  /** The row they went to next. Null only for one that ends on the road. */
  toKey: string | null;
}

/** One visit behind a row on the timesheet. */
export interface TimesheetJob {
  inspectionId: string;
  type: InspectionType;
  /** Booked as the quarter's Tenant Benefit Package, whatever inspection it carries. */
  benefitPackage: boolean;
  status: InspectionStatus;
}

/**
 * How a visit's Jobber title says it is the benefit package: "Q4 2026 Tenant
 * Benefit Package", or the office's short "TBP" -- the same two phrases the
 * Jobber sync types a visit by (`jobber.visit-type.ts`).
 */
const BENEFIT_PACKAGE_TITLE = /tenant benefit package|\btbp\b/i;

/** What reading one technician's day did. */
export interface DayRecompute {
  day: string;
  technicianId: string;
  /** False when the day already said exactly this, and nothing was written. */
  changed: boolean;
  onsiteSeconds: number;
  drivingSeconds: number;
  /** The phone silent between two places. */
  generalSeconds: number;
  /** Standing still between properties somewhere that is not one. */
  stopSeconds: number;
  fixesRead: number;
  fixesDiscarded: number;
}

/** One property on a technician's day: its circle, and what they were there for. */
interface DayPlace {
  fence: DayFence;
  name: string;
  /** The day's visits here, the one its time is filed under first. */
  inspectionIds: string[];
  /** Jobber's visits here that are not one of those. */
  jobber: JobberDayPlace[];
}

/** What a building has to say to be a place on the day. */
const FENCE_BUILDING_SELECT = {
  id: true,
  name: true,
  latitude: true,
  longitude: true,
  geofence: {
    select: { latitude: true, longitude: true, enterRadiusMeters: true, exitRadiusMeters: true },
  },
} satisfies Prisma.PropertywareBuildingSelect;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A visit is on a day when it is booked for it or was worked on it.
 *
 * The second half is for the job done a day early or late, which is still
 * where the technician was. `startedAt` and `submittedAt` find the day and
 * nothing else; they are never the hours.
 */
const onDay = (start: Date, end: Date): Prisma.InspectionWhereInput[] => [
  { scheduledAt: { gte: start, lt: end } },
  { startedAt: { gte: start, lt: end } },
  { submittedAt: { gte: start, lt: end } },
];

/**
 * Reading a technician's trail as the hours of their day.
 *
 * Derived, and re-derivable. Nothing here is the only copy of anything: the
 * fixes in `TechnicianLocationPing` remain the record and this is a reading of
 * them, so a corrected property pin or a changed rule fixes last week's
 * timesheet rather than only next week's. Reading a day again replaces what
 * the last reading wrote for it, which is why it can be run as often as
 * anybody likes.
 *
 * **Start job and End job play no part.** The office was explicit on
 * 2026-10-06: a technician looks round a property before pressing Start and
 * does not always press End when they leave, so the buttons cannot be what
 * somebody is paid from. Neither timestamp is read anywhere in this file. A
 * visit is on a technician's day because it is booked for that day or was
 * worked on it, and the hours come from where the phone was.
 *
 * The arithmetic itself is `computeDayLedger` in shared. This service is what
 * feeds it -- which properties count, which fixes -- and what decides how its
 * answer is written down without disturbing an hour a person has decided.
 */
@Injectable()
export class TimeTrackingService {
  private readonly logger = new Logger(TimeTrackingService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    /**
     * Jobber's visits on the day, as places (the office, 2026-12-10). Optional
     * so a test can read a day of inspections alone.
     */
    @Optional() @Inject(JobberDayService) private readonly jobberDays?: JobberDayService,
  ) {}

  /**
   * The most days one request may read again.
   *
   * A month, because the trail is kept for thirty days and there is nothing
   * older to read. Each day is a query for its fixes, so an unbounded range
   * would be a request that runs for minutes and times out having done some
   * unknowable part of the work.
   */
  static readonly MAX_RANGE_DAYS = 31;

  /**
   * One reading of a technician's day at a time.
   *
   * A day is read when a technician submits, again by the sweep every few
   * minutes, and whenever the office asks. Two of those at once would each
   * look at what is stored, each decide what to add, and both add it -- the
   * same hour on the timesheet twice. So readings of one technician's day
   * queue behind each other here.
   *
   * In this process, which is the only one there is: the backend runs as a
   * single container. If that ever changes, the write below still mends
   * itself -- a row the day does not call for is removed by the next reading
   * -- but two instances could disagree for the minutes in between.
   */
  private readonly reading = new Map<string, Promise<unknown>>();

  private oneAtATime<T>(key: string, run: () => Promise<T>): Promise<T> {
    const before = this.reading.get(key) ?? Promise.resolve();
    const mine = before.then(run, run);
    this.reading.set(key, mine);
    const done = () => {
      if (this.reading.get(key) === mine) this.reading.delete(key);
    };
    mine.then(done, done);
    return mine;
  }

  /**
   * Read one technician's day from the trail, and store it.
   *
   * `day` is a Texas calendar day. `actor` is null when nobody asked -- a
   * submission, or the sweep -- and the audit says which it was: two null
   * actor columns already mean "no person", but they mean that for an
   * anonymous write too, and on a table these hours are paid from the
   * difference between "somebody asked" and "it simply happened" is the point
   * of auditing at all.
   */
  recomputeDay(
    organizationId: string,
    technicianId: string,
    day: string,
    actor: AuthenticatedUser | null,
  ): Promise<DayRecompute> {
    if (!DAY.test(day)) throw new ApplicationError(422, 'BAD_DATES', 'Give the day as YYYY-MM-DD.');
    return this.oneAtATime(`${organizationId}:${technicianId}:${day}`, () =>
      this.readDay(organizationId, technicianId, day, actor),
    );
  }

  /**
   * The same reading, for a caller with nothing to do about a failure.
   *
   * A submission must not fail because its hours could not be read, and a
   * sweep that threw on one technician would stop reading everybody after
   * them. Reported, and null handed back so the caller can count it.
   */
  async recomputeDayAutomatically(
    organizationId: string,
    technicianId: string,
    day: string = businessDate(),
  ): Promise<DayRecompute | null> {
    try {
      return await this.recomputeDay(organizationId, technicianId, day, null);
    } catch (error) {
      this.logger.warn({
        event: 'time_day_not_recomputed',
        technicianId,
        day,
        reason: error instanceof ApplicationError ? error.code : 'UNEXPECTED',
        message: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private async readDay(
    organizationId: string,
    technicianId: string,
    day: string,
    actor: AuthenticatedUser | null,
  ): Promise<DayRecompute> {
    const { start, end, places, fixes } = await this.dayInputs(organizationId, technicianId, day);
    const visitAt = new Map(
      [...places].flatMap(([id, place]) => (place.inspectionIds[0] ? [[id, place.inspectionIds[0]] as const] : [])),
    );

    /**
     * No trail at all is not an answer, and nothing is written from it.
     *
     * The fixes are pruned after thirty days, and a day read again after that
     * would find nothing and conclude the technician never worked -- every
     * stretch on it deleted by the button meant to put it right. A day the
     * trail is silent for keeps whatever it already says.
     */
    if (!fixes.length)
      return {
        day,
        technicianId,
        changed: false,
        onsiteSeconds: 0,
        drivingSeconds: 0,
        generalSeconds: 0,
        stopSeconds: 0,
        fixesRead: 0,
        fixesDiscarded: 0,
      };

    const ledger = computeDayLedger(fixes, [...places.values()].map((place) => place.fence));

    const scope = { organizationId, technicianId };
    const [kept, stored] = await Promise.all([
      // Hours a person has decided: a correction, or time credited by hand.
      // Anything that touches the day, not only what starts in it -- and a
      // correction touches the day if what it replaced did.
      this.prisma.timeSegment.findMany({
        where: {
          ...scope,
          AND: [
            { OR: [{ source: TimeSegmentSource.MANUAL }, { adjustedAt: { not: null } }] },
            {
              OR: [
                { startedAt: { lt: end }, endedAt: { gt: start } },
                { adjustments: { some: { beforeStartedAt: { lt: end }, beforeEndedAt: { gt: start } } } },
              ],
            },
          ],
        },
        select: {
          startedAt: true,
          endedAt: true,
          adjustments: { select: { beforeStartedAt: true, beforeEndedAt: true } },
        },
      }),
      this.prisma.timeSegment.findMany({
        where: {
          ...scope,
          source: TimeSegmentSource.AUTOMATIC,
          adjustedAt: null,
          startedAt: { gte: start, lt: end },
        },
        select: {
          id: true,
          category: true,
          buildingId: true,
          inspectionId: true,
          startedAt: true,
          endedAt: true,
          durationSeconds: true,
          quietSeconds: true,
          distanceMeters: true,
        },
      }),
    ]);

    /**
     * What the trail says, less what a person has already said.
     *
     * The first version spared a corrected row from deletion and then wrote
     * the trail's own version of the same hour beside it, so one correction
     * followed by one recompute paid the hour twice. Cutting the decided
     * intervals out of the answer is what stops that.
     *
     * What a correction replaced is cut out as well as what it says now. An
     * administrator who shortens a visit from an hour to half is saying the
     * technician was not working for the other half; the trail still says
     * they were, and would write the half hour straight back.
     */
    const decided = kept.flatMap((row) => [
      { startedAt: row.startedAt.getTime(), endedAt: row.endedAt.getTime() },
      ...row.adjustments.map((was) => ({
        startedAt: was.beforeStartedAt.getTime(),
        endedAt: was.beforeEndedAt.getTime(),
      })),
    ]);
    const wanted = withoutIntervals(ledger.stretches, decided).map((stretch) => ({
      category: stretch.category,
      buildingId: stretch.fenceId,
      inspectionId: stretch.fenceId ? (visitAt.get(stretch.fenceId) ?? null) : null,
      startedAt: new Date(stretch.startedAt),
      endedAt: new Date(stretch.endedAt),
      durationSeconds: stretch.durationSeconds,
      quietSeconds: stretch.quietSeconds,
      distanceMeters: stretch.distanceMeters ?? null,
      // Where a stop was, for naming it and drawing it on the map. Written once,
      // when the stop is first seen: what it is called is looked up from here.
      placeLatitude: stretch.position?.latitude ?? null,
      placeLongitude: stretch.position?.longitude ?? null,
    }));

    /**
     * Written as a difference, not as delete-everything-and-insert.
     *
     * Today is read every few minutes while the technician is still out, and
     * almost all of it is the same each time: the visits already finished have
     * not moved, and the one in progress has only grown. Replacing every row
     * would give every stretch a new id on every reading, and the office
     * correcting a stretch would find it gone between opening the dialog and
     * saving it. So a stretch that is still there keeps its row, one that grew
     * is updated, and only what the day no longer calls for is removed --
     * which is also what removes the rows the per-job reading left behind,
     * and any duplicate a second writer might ever leave.
     */
    const spare = [...stored];
    const creates: typeof wanted = [];
    const updates: {
      id: string;
      data: Omit<(typeof wanted)[number], 'category' | 'buildingId' | 'startedAt' | 'placeLatitude' | 'placeLongitude'>;
    }[] = [];
    for (const row of wanted) {
      const index = spare.findIndex(
        (old) =>
          old.category === row.category &&
          old.buildingId === row.buildingId &&
          old.startedAt.getTime() === row.startedAt.getTime(),
      );
      if (index === -1) {
        creates.push(row);
        continue;
      }
      const [old] = spare.splice(index, 1);
      if (
        old!.endedAt.getTime() !== row.endedAt.getTime() ||
        old!.durationSeconds !== row.durationSeconds ||
        old!.quietSeconds !== row.quietSeconds ||
        old!.distanceMeters !== row.distanceMeters ||
        old!.inspectionId !== row.inspectionId
      )
        updates.push({
          id: old!.id,
          data: {
            inspectionId: row.inspectionId,
            endedAt: row.endedAt,
            durationSeconds: row.durationSeconds,
            quietSeconds: row.quietSeconds,
            distanceMeters: row.distanceMeters,
          },
        });
    }

    /**
     * The per-job reading listed every silence as a question for the office.
     * A silence is counted now, so an open question about this day has been
     * answered and is removed. One somebody settled is their decision and
     * stays, as does any time they credited for it.
     */
    const openGaps = await this.prisma.trackingGap.count({
      where: { ...scope, resolvedAt: null, startedAt: { gte: start, lt: end } },
    });

    const changed = Boolean(spare.length || updates.length || creates.length || openGaps);
    const secondsOf = (category: (typeof wanted)[number]['category']) =>
      wanted.filter((row) => row.category === category).reduce((sum, row) => sum + row.durationSeconds, 0);
    const onsiteSeconds = secondsOf('ONSITE');
    const drivingSeconds = secondsOf('DRIVING');
    const generalSeconds = secondsOf('GENERAL');
    const stopSeconds = secondsOf('STOP');
    const result: DayRecompute = {
      day,
      technicianId,
      changed,
      onsiteSeconds,
      drivingSeconds,
      generalSeconds,
      stopSeconds,
      fixesRead: fixes.length,
      fixesDiscarded: ledger.discardedFixes,
    };
    // Nothing to say, so nothing is written -- not the rows, and not an audit
    // entry for a reading that changed nobody's hours.
    if (!changed) return result;

    await this.prisma.$transaction(async (tx) => {
      if (spare.length)
        await tx.timeSegment.deleteMany({ where: { ...scope, id: { in: spare.map((old) => old.id) } } });
      for (const update of updates)
        await tx.timeSegment.update({ where: { id: update.id }, data: update.data });
      if (creates.length)
        await tx.timeSegment.createMany({ data: creates.map((row) => ({ ...scope, ...row })) });
      if (openGaps)
        await tx.trackingGap.deleteMany({
          where: { ...scope, resolvedAt: null, startedAt: { gte: start, lt: end } },
        });
    });

    await this.prisma.auditLog.create({
      data: {
        organizationId,
        ...(actor ? auditActor(actor) : { actorUserId: null, actorApiClientId: null }),
        action: actor ? 'TIME_DAY_RECOMPUTED' : 'TIME_DAY_RECOMPUTED_AUTOMATICALLY',
        entityType: 'UserProfile',
        entityId: technicianId,
        // Counts and durations only: never the coordinates themselves.
        metadata: {
          day,
          onsiteSeconds,
          drivingSeconds,
          generalSeconds,
          stopSeconds,
          quietSeconds: wanted.reduce((sum, row) => sum + row.quietSeconds, 0),
          stretches: wanted.length,
          stops: wanted.filter((row) => row.category === 'STOP').length,
          properties: places.size,
          fixesRead: fixes.length,
          fixesDiscarded: ledger.discardedFixes,
        },
      },
    });

    this.logger.log(
      `Day ${day} read for technician ${technicianId}: ${Math.round(onsiteSeconds / 60)} min on site, ` +
        `${Math.round(drivingSeconds / 60)} min driving, ${Math.round(stopSeconds / 60)} min at stops, ` +
        `${Math.round(generalSeconds / 60)} min general, from ${fixes.length} fixes at ${places.size} properties.`,
    );

    return result;
  }

  /**
   * What a day is read from: the properties whose circles count, and the
   * technician's positions.
   *
   * The properties are the ones this technician has a visit at -- the
   * office's decision. Any of 589 circles would start the clock for somebody
   * waiting at a red light outside a house we happen to manage. A visit is
   * "today's" when it is booked for today or was worked today: the second half
   * is for the job done a day early or late, which is still where the
   * technician was. `startedAt` and `submittedAt` are read here to find which
   * day a visit fell on, and for nothing else. They are never the hours.
   *
   * And every visit Jobber has on their day with a property here (the office,
   * 2026-12-10): a work order, a sign, a filter or pest visit is never an
   * inspection, and the time spent at one was read as the drive. From what
   * the sync stored; nothing here asks Jobber.
   */
  private async dayInputs(organizationId: string, technicianId: string, day: string) {
    const instant = businessDayFromQuery(day);
    const { start, end } = businessDayBounds(instant);
    const [visits, jobber, fixes, wideFrom] = await Promise.all([
      this.prisma.inspection.findMany({
        where: {
          organizationId,
          propertywareBuildingId: { not: null },
          assignments: { some: { isCurrent: true, technicianId } },
          OR: onDay(start, end),
        },
        select: { id: true, propertywareBuilding: { select: FENCE_BUILDING_SELECT } },
        // The first visit at a building is the one its on-site time is filed
        // under, so the order has to be the same on every reading.
        orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }],
      }),
      this.jobberDays
        ? this.jobberDays.jobberPlacesOn(organizationId, instant).then((map) => map.get(technicianId) ?? [])
        : Promise.resolve([] as JobberDayPlace[]),
      this.fixesIn(organizationId, technicianId, start, end),
      this.wideCircleFrom(organizationId),
    ]);
    // 20/30 for a day before the 30/40 circle began, 30/40 from it.
    const circle = defaultCircleOn(day, wideFrom);

    const places = new Map<string, DayPlace>();
    const add = (building: Parameters<TimeTrackingService['fenceFor']>[0] & { name: string }) => {
      const fence = this.fenceFor(building, circle);
      if (fence && !places.has(fence.id))
        places.set(fence.id, { fence, name: building!.name, inspectionIds: [], jobber: [] });
      return fence ? places.get(fence.id)! : null;
    };
    for (const visit of visits)
      if (visit.propertywareBuilding) add(visit.propertywareBuilding)?.inspectionIds.push(visit.id);

    const onlyJobber = [
      ...new Set(jobber.flatMap((visit) => (visit.buildingId && !places.has(visit.buildingId) ? [visit.buildingId] : []))),
    ];
    if (onlyJobber.length)
      for (const building of await this.prisma.propertywareBuilding.findMany({
        where: { organizationId, id: { in: onlyJobber } },
        select: FENCE_BUILDING_SELECT,
        orderBy: { id: 'asc' },
      }))
        add(building);
    for (const visit of jobber) {
      const place = visit.buildingId ? places.get(visit.buildingId) : undefined;
      if (place && !(visit.inspectionId && place.inspectionIds.includes(visit.inspectionId))) place.jobber.push(visit);
    }

    return { start, end, places, fixes };
  }

  /**
   * One technician's day for the map, read by the same rule, from the same
   * places and positions, as the timesheet (the office, 2026-12-10).
   *
   * Read now rather than from the stored rows, because the map is watched
   * while the day happens and the sweep writes it every five minutes. Nothing
   * is written: a person's correction belongs on the timesheet, and the map
   * shows what the phone said. A stop's name is the timesheet's, looked up by
   * the sweep and found here by when the stop began -- the same reading gives
   * the same start. Costs no lookup of any kind.
   */
  async readingFor(organizationId: string, technicianId: string, day: string): Promise<DayReading | null> {
    if (!DAY.test(day)) throw new ApplicationError(422, 'BAD_DATES', 'Give the day as YYYY-MM-DD.');
    const { start, end, places, fixes } = await this.dayInputs(organizationId, technicianId, day);
    if (!fixes.length) return null;
    const ledger = computeDayLedger(fixes, [...places.values()].map((place) => place.fence));

    const named = ledger.stretches.some((stretch) => stretch.category === 'STOP')
      ? await this.prisma.timeSegment.findMany({
          where: { organizationId, technicianId, category: 'STOP', startedAt: { gte: start, lt: end } },
          select: { id: true, startedAt: true, placeKind: true, placeName: true, placeAddress: true, placeCategory: true },
        })
      : [];
    const stopAt = new Map(named.map((row) => [row.startedAt.getTime(), row]));

    const totals = { onSiteSeconds: 0, drivingSeconds: 0, stopSeconds: 0, generalSeconds: 0, stops: 0 };
    const stretches = ledger.stretches.map((stretch) => {
      if (stretch.category === 'ONSITE') totals.onSiteSeconds += stretch.durationSeconds;
      else if (stretch.category === 'STOP') {
        totals.stopSeconds += stretch.durationSeconds;
        totals.stops += 1;
      } else if (stretch.category === 'GENERAL') totals.generalSeconds += stretch.durationSeconds;
      else totals.drivingSeconds += stretch.durationSeconds;
      const row = stretch.category === 'STOP' ? stopAt.get(stretch.startedAt) : undefined;
      return {
        kind: stretch.category,
        placeId: stretch.fenceId,
        startedAt: new Date(stretch.startedAt).toISOString(),
        endedAt: new Date(stretch.endedAt).toISOString(),
        seconds: stretch.durationSeconds,
        quietSeconds: stretch.quietSeconds,
        distanceMeters: stretch.distanceMeters ?? null,
        stop: stretch.position
          ? {
              id: row?.id ?? null,
              latitude: stretch.position.latitude,
              longitude: stretch.position.longitude,
              kind: row?.placeKind ?? null,
              name: row?.placeName ?? null,
              address: row?.placeAddress ?? null,
              category: row?.placeCategory ?? null,
            }
          : null,
      };
    });

    return {
      stretches,
      places: [...places.values()].map((place) => ({
        id: place.fence.id,
        name: place.name,
        latitude: place.fence.latitude,
        longitude: place.fence.longitude,
        inspectionIds: place.inspectionIds,
        jobber: place.jobber.map(({ jobberVisitId, title, jobNumber, completed }) => ({
          jobberVisitId,
          title,
          jobNumber,
          completed,
        })),
      })),
      firstFixAt: new Date(fixes[0]!.at).toISOString(),
      lastFixAt: new Date(fixes[fixes.length - 1]!.at).toISOString(),
      totals,
    };
  }

  /**
   * Read every technician's days in a range again.
   *
   * The office's button. It is how a change of rule reaches days already on
   * the timesheet -- the 20 m circle, on the day this was written -- and how a
   * corrected property pin does. Hours somebody corrected by hand are left
   * exactly as they are; everything else in the range is whatever the trail
   * says now.
   */
  async recalculate(user: AuthenticatedUser, query: { from: string; to: string }) {
    const { organizationId } = user;
    const { from, to } = this.rangeFor(query);
    const days = this.daysIn(query.from, query.to);
    if (days.length > TimeTrackingService.MAX_RANGE_DAYS)
      throw new ApplicationError(
        422,
        'RANGE_TOO_LONG',
        `Recalculate up to ${TimeTrackingService.MAX_RANGE_DAYS} days at a time.`,
      );

    // Anybody with a trail in the range, and anybody with hours in it: the
    // second is how hours whose trail has since been pruned are not skipped
    // in silence, and how the rows of an earlier rule are cleared away.
    const [tracked, timed] = await Promise.all([
      this.prisma.technicianLocationPing.groupBy({
        by: ['technicianId'],
        where: { organizationId, recordedAt: { gte: from, lt: to } },
      }),
      this.prisma.timeSegment.groupBy({
        by: ['technicianId'],
        where: { organizationId, startedAt: { gte: from, lt: to } },
      }),
    ]);
    const technicians = [...new Set([...tracked, ...timed].map((row) => row.technicianId))];

    let changed = 0;
    for (const technicianId of technicians)
      for (const day of days) {
        // Sequential on purpose: this shares a database with the handsets
        // reporting their positions, which is the one thing that cannot wait.
        const result = await this.recomputeDay(organizationId, technicianId, day, user);
        if (result.changed) changed += 1;
      }

    return { days: days.length, technicians: technicians.length, changed };
  }

  /**
   * A pair of Texas calendar days as the instants either side of them.
   *
   * Texas days, because that is the day a technician works: read as UTC days,
   * an evening visit landed on the following day's timesheet.
   */
  private rangeFor(query: { from: string; to: string }) {
    if (!DAY.test(query.from) || !DAY.test(query.to))
      throw new ApplicationError(422, 'BAD_DATES', 'Give the dates as YYYY-MM-DD.');
    if (query.to < query.from) throw new ApplicationError(422, 'BAD_RANGE', 'The last day is before the first.');
    return {
      from: businessDayBounds(businessDayFromQuery(query.from)).start,
      to: businessDayBounds(businessDayFromQuery(query.to)).end,
    };
  }

  /** Every calendar day from one to another, both included. */
  private daysIn(from: string, to: string): string[] {
    const days: string[] = [];
    // Noon, so that adding a day's worth of milliseconds cannot land on the
    // wrong date whatever the clocks did that night.
    for (let at = Date.parse(`${from}T12:00:00.000Z`); at <= Date.parse(`${to}T12:00:00.000Z`); at += 86_400_000)
      days.push(new Date(at).toISOString().slice(0, 10));
    return days;
  }

  /**
   * What each technician worked on one Texas day, property by property.
   *
   * One day because the office settles it a day at a time, and a range made
   * the page fetch and draw a fortnight of stretches to look at one of them.
   * One row per property because that is how the office reads a visit: a
   * technician who stepped out to the van three times was at that house once,
   * and four rows at one address on one day read as four jobs.
   */
  /**
   * A job's labor, from the timesheet (the office, 2026-12-15, on what tracks a
   * technician's time once Jobber is removed: "Automatic time first ... Labor
   * shows that: arrival, departure, hours inside").
   *
   * The on-site stretches the sweep already wrote for the job's property on
   * the job's days -- the day it is booked for, and the days it was started and
   * submitted on -- a row a technician a day. Nothing is read from a phone or a
   * provider here and nothing is worked out again: two reads of this app's own
   * database, and a third to say whether another job shares the property those
   * days. The hours are the stay at the property, as the timesheet has them,
   * so two jobs there on one day show the same stay and it is not divided.
   */
  async jobLabor(user: AuthenticatedUser, inspectionId: string): Promise<JobAutoLabor> {
    const organizationId = user.organizationId;
    const job = await this.prisma.inspection.findFirst({
      where: { id: inspectionId, organizationId },
      select: { id: true, scheduledAt: true, startedAt: true, submittedAt: true, propertywareBuildingId: true },
    });
    if (!job) throw new ApplicationError(404, 'INSPECTION_NOT_FOUND', 'That job is not here.');
    // `scheduledAt` is the day itself, held as its UTC midnight; the other two are instants.
    const days = [
      ...new Set([
        job.scheduledAt.toISOString().slice(0, 10),
        ...(job.startedAt ? [businessDate(job.startedAt)] : []),
        ...(job.submittedAt ? [businessDate(job.submittedAt)] : []),
      ]),
    ];
    const bounds = days.map((day) => businessDayBounds(businessInstant(day, '12:00:00')));
    const onTheDays = bounds.map(({ start, end }) => ({ startedAt: { gte: start, lt: end } }));
    const segments = await this.prisma.timeSegment.findMany({
      where: {
        organizationId,
        category: TimeSegmentCategory.ONSITE,
        OR: [
          { inspectionId: job.id },
          ...(job.propertywareBuildingId ? [{ buildingId: job.propertywareBuildingId, OR: onTheDays }] : []),
        ],
      },
      orderBy: { startedAt: 'asc' },
      take: 500,
      select: {
        technicianId: true,
        startedAt: true,
        endedAt: true,
        durationSeconds: true,
        quietSeconds: true,
        source: true,
        adjustedAt: true,
        technician: { select: { displayName: true } },
      },
    });
    const rows = new Map<string, JobAutoLaborRow & { last: Date }>();
    for (const segment of segments) {
      const date = businessDate(segment.startedAt);
      const key = `${segment.technicianId}|${date}`;
      const corrected = segment.source !== TimeSegmentSource.AUTOMATIC || segment.adjustedAt !== null;
      const row = rows.get(key);
      if (!row) {
        rows.set(key, {
          technicianId: segment.technicianId,
          technician: segment.technician.displayName,
          date,
          arrivedAt: segment.startedAt.toISOString(),
          leftAt: segment.endedAt.toISOString(),
          seconds: segment.durationSeconds,
          quietSeconds: segment.quietSeconds,
          corrected,
          last: segment.endedAt,
        });
        continue;
      }
      if (segment.endedAt > row.last) {
        row.last = segment.endedAt;
        row.leftAt = segment.endedAt.toISOString();
      }
      row.seconds += segment.durationSeconds;
      row.quietSeconds += segment.quietSeconds;
      row.corrected ||= corrected;
    }
    const sharedWithJobs = job.propertywareBuildingId
      ? await this.prisma.inspection.count({
          where: {
            organizationId,
            id: { not: job.id },
            propertywareBuildingId: job.propertywareBuildingId,
            status: { not: VisitStatus.CANCELLED },
            scheduledAt: { in: days.map((day) => new Date(`${day}T00:00:00.000Z`)) },
          },
        })
      : 0;
    const list = [...rows.values()].map((held): JobAutoLaborRow => {
      const row: JobAutoLaborRow & { last?: Date } = { ...held };
      delete row.last;
      return row;
    });
    return { rows: list, totalSeconds: list.reduce((sum, row) => sum + row.seconds, 0), sharedWithJobs };
  }

  /**
   * The week view: every technician's hours for each day, Sunday to Saturday
   * (2026-12-30, to set beside the cameras' shifts).
   *
   * One read of the week's stretches, counted by the day's own rule -- a
   * stretch on the Texas day it started -- so a day's cell and that day's page
   * always agree. Totals and the day's two ends only: no name of a place, no
   * job, and nothing asked of anybody else.
   */
  async week(user: AuthenticatedUser, query: { date: string }): Promise<TimesheetWeek> {
    if (!DAY.test(query.date) || Number.isNaN(Date.parse(`${query.date}T12:00:00.000Z`)))
      throw new ApplicationError(422, 'BAD_DATES', 'Give the day as YYYY-MM-DD.');
    const days = businessWeekOf(query.date);
    const { start } = businessDayBounds(businessDayFromQuery(days[0]));
    const { end } = businessDayBounds(businessDayFromQuery(days[6]));
    const segments = await this.prisma.timeSegment.findMany({
      where: { organizationId: user.organizationId, startedAt: { gte: start, lt: end } },
      select: {
        technicianId: true,
        startedAt: true,
        endedAt: true,
        durationSeconds: true,
        technician: { select: { displayName: true } },
      },
      orderBy: { startedAt: 'asc' },
    });

    const rows = new Map<string, TimesheetWeek['technicians'][number]>();
    for (const segment of segments) {
      const row = rows.get(segment.technicianId) ?? {
        technicianId: segment.technicianId,
        technician: segment.technician.displayName,
        days: {},
      };
      rows.set(segment.technicianId, row);
      const date = businessDate(segment.startedAt);
      const leftAt = segment.endedAt.toISOString();
      const day = row.days[date];
      if (!day) {
        row.days[date] = { arrivedAt: segment.startedAt.toISOString(), leftAt, totalSeconds: segment.durationSeconds };
        continue;
      }
      if (leftAt > day.leftAt) day.leftAt = leftAt;
      day.totalSeconds += segment.durationSeconds;
    }
    return {
      days,
      // By name: the rows keep their places from week to week.
      technicians: [...rows.values()].sort((left, right) => left.technician.localeCompare(right.technician)),
    };
  }

  async timesheet(user: AuthenticatedUser, query: { technicianId?: string; date: string }) {
    const { organizationId } = user;
    if (!DAY.test(query.date)) throw new ApplicationError(422, 'BAD_DATES', 'Give the day as YYYY-MM-DD.');
    const { start, end } = businessDayBounds(businessDayFromQuery(query.date));

    const segments = await this.prisma.timeSegment.findMany({
      where: {
        organizationId,
        startedAt: { gte: start, lt: end },
        ...(query.technicianId ? { technicianId: query.technicianId } : {}),
      },
      select: {
        id: true,
        technicianId: true,
        inspectionId: true,
        buildingId: true,
        category: true,
        startedAt: true,
        endedAt: true,
        durationSeconds: true,
        quietSeconds: true,
        distanceMeters: true,
        source: true,
        adjustedAt: true,
        placeKind: true,
        placeName: true,
        placeAddress: true,
        placeCategory: true,
        placeLatitude: true,
        placeLongitude: true,
        technician: { select: { displayName: true } },
        building: { select: { addressLine1: true } },
        inspection: { select: { propertywareBuilding: { select: { addressLine1: true } } } },
      },
      orderBy: [{ technicianId: 'asc' }, { startedAt: 'asc' }],
    });

    const mayLocate = user.permissions.includes('technicians:locate');
    const totals = new Map<string, TimesheetTotal>();
    const visits = new Map<string, TimesheetVisit>();
    const stops: TimesheetStop[] = [];
    const drives: TimesheetDrive[] = [];
    // Per technician: the row they were last at, and the drives since it that
    // are still waiting to learn where they went. Segments come in time order.
    const lastRow = new Map<string, string>();
    const headingFor = new Map<string, TimesheetDrive[]>();
    const arrive = (technicianId: string, rowKey: string) => {
      for (const drive of headingFor.get(technicianId) ?? []) drive.toKey = rowKey;
      headingFor.set(technicianId, []);
      lastRow.set(technicianId, rowKey);
    };
    for (const segment of segments) {
      const total = totals.get(segment.technicianId) ?? {
        technicianId: segment.technicianId,
        technician: segment.technician.displayName,
        onsiteSeconds: 0,
        drivingSeconds: 0,
        generalSeconds: 0,
        stopSeconds: 0,
        totalSeconds: 0,
        quietSeconds: 0,
      };
      totals.set(segment.technicianId, total);
      total.totalSeconds += segment.durationSeconds;
      total.quietSeconds += segment.quietSeconds;
      if (segment.category === 'STOP') {
        total.stopSeconds += segment.durationSeconds;
        arrive(segment.technicianId, segment.id);
        if (mayLocate)
          stops.push({
            key: segment.id,
            technicianId: segment.technicianId,
            technician: segment.technician.displayName,
            arrivedAt: segment.startedAt.toISOString(),
            leftAt: segment.endedAt.toISOString(),
            durationSeconds: segment.durationSeconds,
            quietSeconds: segment.quietSeconds,
            place: segment.placeKind
              ? {
                  kind: segment.placeKind,
                  name: segment.placeName,
                  address: segment.placeAddress,
                  category: segment.placeCategory,
                }
              : null,
            latitude: segment.placeLatitude ? Number(segment.placeLatitude) : null,
            longitude: segment.placeLongitude ? Number(segment.placeLongitude) : null,
          });
        continue;
      }
      /**
       * Everything else away from a property: the drive, and the silences.
       *
       * A `GENERAL` row's silence is general time and the rest of it the
       * drive. Since 2026-12-10 that is all of it -- a silence is a row of its
       * own -- but a row read before then is the drive and its silences
       * together, and a day older than the trail cannot be read again to split
       * it. So it is split here, by the silence it carries, and the totals are
       * right for every day on the page.
       */
      if (segment.category !== 'ONSITE') {
        const silent = segment.category === 'GENERAL' ? Math.min(segment.quietSeconds, segment.durationSeconds) : 0;
        total.generalSeconds += silent;
        total.drivingSeconds += segment.durationSeconds - silent;
        const drive: TimesheetDrive = {
          key: segment.id,
          technicianId: segment.technicianId,
          technician: segment.technician.displayName,
          startedAt: segment.startedAt.toISOString(),
          endedAt: segment.endedAt.toISOString(),
          durationSeconds: segment.durationSeconds,
          quietSeconds: segment.quietSeconds,
          kind: segment.category === 'GENERAL' && silent >= segment.durationSeconds ? 'GENERAL' : 'DRIVING',
          distanceMeters: segment.distanceMeters,
          fromKey: lastRow.get(segment.technicianId) ?? null,
          toKey: null,
        };
        drives.push(drive);
        headingFor.set(segment.technicianId, [...(headingFor.get(segment.technicianId) ?? []), drive]);
        continue;
      }
      total.onsiteSeconds += segment.durationSeconds;

      // The property, or the visit for a row from before stretches named one.
      const place = segment.buildingId ?? segment.inspectionId ?? segment.id;
      const key = `${segment.technicianId}:${place}:${query.date}`;
      arrive(segment.technicianId, key);
      const startedAt = segment.startedAt.toISOString();
      const endedAt = segment.endedAt.toISOString();
      const visit = visits.get(key);
      if (!visit) {
        visits.set(key, {
          key,
          technicianId: segment.technicianId,
          technician: segment.technician.displayName,
          buildingId: segment.buildingId,
          inspectionId: segment.inspectionId,
          address:
            segment.building?.addressLine1 ?? segment.inspection?.propertywareBuilding?.addressLine1 ?? null,
          arrivedAt: startedAt,
          leftAt: endedAt,
          onsiteSeconds: segment.durationSeconds,
          quietSeconds: segment.quietSeconds,
          stays: 1,
          segmentIds: [segment.id],
          adjusted: Boolean(segment.adjustedAt),
          addedByHand: segment.source === TimeSegmentSource.MANUAL,
          jobs: [],
          jobber: [],
        });
        continue;
      }
      // In time order, so the first row seen is the arrival -- but a corrected
      // stretch can end after a later one, so the departure is the latest end.
      if (endedAt > visit.leftAt) visit.leftAt = endedAt;
      visit.inspectionId ??= segment.inspectionId;
      visit.onsiteSeconds += segment.durationSeconds;
      visit.quietSeconds += segment.quietSeconds;
      visit.stays += 1;
      visit.segmentIds.push(segment.id);
      visit.adjusted ||= Boolean(segment.adjustedAt);
      visit.addedByHand ||= segment.source === TimeSegmentSource.MANUAL;
    }

    await this.attachJobs(organizationId, [...visits.values()], query.date, start, end);
    await this.attachJobber(organizationId, [...visits.values()], query.date);

    return {
      date: query.date,
      totals: [...totals.values()].sort((left, right) => right.totalSeconds - left.totalSeconds),
      visits: [...visits.values()].sort(
        (left, right) =>
          left.technician.localeCompare(right.technician) || left.arrivedAt.localeCompare(right.arrivedAt),
      ),
      drives: drives.sort(
        (left, right) =>
          left.technician.localeCompare(right.technician) || left.startedAt.localeCompare(right.startedAt),
      ),
      // Left out, not emptied, for somebody who may not see where: an empty
      // list would say there were no stops.
      ...(mayLocate
        ? {
            stops: stops.sort(
              (left, right) =>
                left.technician.localeCompare(right.technician) || left.arrivedAt.localeCompare(right.arrivedAt),
            ),
          }
        : {}),
    };
  }

  /**
   * What each row was for: the visits behind it, by the rule that made its
   * property's circle count in the first place -- the technician's own visits
   * there, booked for the day or worked on it. The row's filed visit is always
   * among them, so a row from before stretches named a property still says
   * what it was.
   *
   * Read once for the whole sheet, not per row, and in the order the time is
   * filed by, so the visit the hours are kept under comes first.
   */
  private async attachJobs(
    organizationId: string,
    rows: TimesheetVisit[],
    date: string,
    start: Date,
    end: Date,
  ): Promise<void> {
    if (!rows.length) return;
    const buildingIds = [...new Set(rows.flatMap((row) => (row.buildingId ? [row.buildingId] : [])))];
    const technicianIds = [...new Set(rows.map((row) => row.technicianId))];
    const filedIds = [...new Set(rows.flatMap((row) => (row.inspectionId ? [row.inspectionId] : [])))];

    const inspections = await this.prisma.inspection.findMany({
      where: {
        organizationId,
        OR: [
          ...(buildingIds.length
            ? [
                {
                  propertywareBuildingId: { in: buildingIds },
                  assignments: { some: { isCurrent: true, technicianId: { in: technicianIds } } },
                  OR: onDay(start, end),
                },
              ]
            : []),
          ...(filedIds.length ? [{ id: { in: filedIds } }] : []),
        ],
      },
      select: {
        id: true,
        inspectionType: true,
        status: true,
        jobberVisitTitle: true,
        propertywareBuildingId: true,
        scheduledAt: true,
        startedAt: true,
        submittedAt: true,
        assignments: { where: { isCurrent: true }, select: { technicianId: true } },
      },
      orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }],
    });

    const within = (instant: Date | null) => Boolean(instant && instant >= start && instant < end);
    for (const row of rows) {
      row.jobs = inspections
        .filter(
          (inspection) =>
            inspection.id === row.inspectionId ||
            (row.buildingId !== null &&
              inspection.propertywareBuildingId === row.buildingId &&
              inspection.assignments.some((assignment) => assignment.technicianId === row.technicianId) &&
              // A day column, so its UTC date is the day; the other two are instants.
              (inspection.scheduledAt.toISOString().slice(0, 10) === date ||
                within(inspection.startedAt) ||
                within(inspection.submittedAt))),
        )
        .sort((left, right) => Number(right.id === row.inspectionId) - Number(left.id === row.inspectionId))
        .map((inspection) => ({
          inspectionId: inspection.id,
          type: inspection.inspectionType,
          benefitPackage: BENEFIT_PACKAGE_TITLE.test(inspection.jobberVisitTitle ?? ''),
          status: inspection.status,
        }));
    }
  }

  /**
   * Jobber's visits behind a row that are not an inspection here: what the
   * technician was at a property for when the app has no job there (the
   * office, 2026-12-10). Read once for the sheet, from what the sync stored.
   */
  private async attachJobber(organizationId: string, rows: TimesheetVisit[], date: string): Promise<void> {
    if (!this.jobberDays || !rows.some((row) => row.buildingId)) return;
    const byTechnician = await this.jobberDays.jobberPlacesOn(organizationId, businessDayFromQuery(date));
    for (const row of rows) {
      const known = new Set(row.jobs.map((job) => job.inspectionId));
      row.jobber = (byTechnician.get(row.technicianId) ?? [])
        .filter(
          (visit) =>
            visit.buildingId !== null &&
            visit.buildingId === row.buildingId &&
            !(visit.inspectionId && known.has(visit.inspectionId)),
        )
        .map(({ title, jobNumber, completed }) => ({ title, jobNumber, completed }));
    }
  }

  /**
   * An administrator correcting a technician's time at one property.
   *
   * The timesheet shows a property once a day, so this corrects it once: every
   * stretch behind the row becomes one stretch, on site from `startedAt` to
   * `endedAt`, and the minutes the trail had called general time inside that
   * span are on site now -- that is what the person is saying.
   *
   * Nothing is overwritten without a record. The first stretch is kept and
   * changed; what the whole visit said before -- first arrival, last departure,
   * the minutes inside -- goes into `TimeAdjustment`; and the corrections any
   * of the others already carried are moved onto it before they go, so the
   * history of the row survives the row being merged. `adjustedAt` is what
   * makes the hours a person's: every later reading of the day works round
   * them, including the span they replaced, so the trail cannot put the old
   * minutes back.
   */
  async correctVisit(
    user: AuthenticatedUser,
    input: { segmentIds: string[]; startedAt: string; endedAt: string; reason: string },
  ) {
    const { organizationId } = user;
    const started = new Date(input.startedAt);
    const ended = new Date(input.endedAt);
    if (Number.isNaN(started.getTime()) || Number.isNaN(ended.getTime()))
      throw new ApplicationError(422, 'BAD_TIMES', 'Give both ends as timestamps.');
    if (ended <= started)
      throw new ApplicationError(422, 'BAD_RANGE', 'The time at a property has to end after it starts.');
    const ids = [...new Set(input.segmentIds)];

    const gone = () =>
      new ApplicationError(
        404,
        'SEGMENT_NOT_FOUND',
        'This visit has changed since the page was loaded. Refresh the page and correct it from there.',
      );

    // Which technician and day, to queue behind any reading of that day.
    const first = await this.prisma.timeSegment.findFirst({
      where: { id: { in: ids }, organizationId },
      select: { technicianId: true, startedAt: true },
      orderBy: { startedAt: 'asc' },
    });
    if (!first) throw gone();
    const day = businessDate(first.startedAt);

    /**
     * Inside the same queue as the sweep. A reading that ran between finding
     * the stretches and replacing them could lengthen one of them, or delete
     * it, and the correction would be made to a visit that no longer exists.
     */
    const result = await this.oneAtATime(`${organizationId}:${first.technicianId}:${day}`, async () => {
      const segments = await this.prisma.timeSegment.findMany({
        where: { id: { in: ids }, organizationId },
        select: {
          id: true,
          technicianId: true,
          category: true,
          buildingId: true,
          inspectionId: true,
          startedAt: true,
          endedAt: true,
          durationSeconds: true,
        },
        orderBy: { startedAt: 'asc' },
      });
      if (segments.length !== ids.length) throw gone();
      const place = (segment: (typeof segments)[number]) => segment.buildingId ?? segment.inspectionId ?? segment.id;
      if (
        segments.some(
          (segment) =>
            segment.category !== 'ONSITE' ||
            segment.technicianId !== first.technicianId ||
            place(segment) !== place(segments[0]!),
        )
      )
        throw new ApplicationError(
          422,
          'NOT_ONE_VISIT',
          'Those stretches are not one technician’s time at one property.',
        );

      const [keep, ...others] = segments as [(typeof segments)[number], ...typeof segments];
      const before = {
        startedAt: keep.startedAt,
        endedAt: new Date(Math.max(...segments.map((segment) => segment.endedAt.getTime()))),
        durationSeconds: segments.reduce((sum, segment) => sum + segment.durationSeconds, 0),
      };
      const durationSeconds = Math.round((ended.getTime() - started.getTime()) / 1000);

      const updated = await this.prisma.$transaction(async (tx) => {
        if (others.length) {
          const otherIds = others.map((segment) => segment.id);
          await tx.timeAdjustment.updateMany({
            where: { organizationId, segmentId: { in: otherIds } },
            data: { segmentId: keep.id },
          });
          await tx.timeSegment.deleteMany({ where: { organizationId, id: { in: otherIds } } });
        }
        await tx.timeAdjustment.create({
          data: {
            organizationId,
            segmentId: keep.id,
            adminId: user.id,
            beforeStartedAt: before.startedAt,
            beforeEndedAt: before.endedAt,
            beforeDurationSeconds: before.durationSeconds,
            afterStartedAt: started,
            afterEndedAt: ended,
            afterDurationSeconds: durationSeconds,
            reason: input.reason.trim(),
          },
        });
        return tx.timeSegment.update({
          where: { id: keep.id },
          data: {
            startedAt: started,
            endedAt: ended,
            durationSeconds,
            // A person's answer, not a reading through a silence.
            quietSeconds: 0,
            adjustedAt: new Date(),
          },
          select: { id: true, startedAt: true, endedAt: true, durationSeconds: true },
        });
      });

      await this.prisma.auditLog.create({
        data: {
          organizationId,
          ...auditActor(user),
          action: 'TIME_VISIT_CORRECTED',
          entityType: 'TimeSegment',
          entityId: keep.id,
          // The change in seconds, not the reason: the reason belongs to the
          // technician as much as the office and lives on the adjustment itself.
          metadata: {
            beforeSeconds: before.durationSeconds,
            afterSeconds: durationSeconds,
            stretchesMerged: segments.length,
          },
        },
      });

      /**
       * The day is read again straight away, still in the queue.
       *
       * The corrected span may now cover minutes the trail had called general
       * time, or another property's, and those rows have to give way or the
       * minutes are counted twice. A failure here does not fail the
       * correction: that is already saved, and the sweep reads today again
       * within minutes.
       */
      await this.readDay(organizationId, first.technicianId, day, user).catch((error: unknown) =>
        this.logger.warn({
          event: 'time_day_not_recomputed_after_correction',
          segmentId: keep.id,
          day,
          message: error instanceof Error ? error.message : String(error),
        }),
      );
      return updated;
    });

    // A correction moved onto another day leaves that day to be read too.
    for (const other of new Set([businessDate(started), businessDate(ended)]))
      if (other !== day)
        await this.recomputeDay(organizationId, first.technicianId, other, user).catch((error: unknown) =>
          this.logger.warn({
            event: 'time_day_not_recomputed_after_correction',
            segmentId: result.id,
            day: other,
            message: error instanceof Error ? error.message : String(error),
          }),
        );

    return {
      id: result.id,
      startedAt: result.startedAt.toISOString(),
      endedAt: result.endedAt.toISOString(),
      durationSeconds: result.durationSeconds,
      adjusted: true,
    };
  }

  /**
   * Where a property's circle is, and how big.
   *
   * The building's own pin unless a geofence row overrides it. A handful of
   * properties are not rooftop-geocoded, and for those the override is the
   * only way to get an honest answer -- so it is a separate row rather than a
   * correction to the building, which the map and the routing also read.
   */
  private fenceFor(
    building: {
      id: string;
      name?: string;
      latitude: Prisma.Decimal | null;
      longitude: Prisma.Decimal | null;
      geofence: {
        latitude: Prisma.Decimal | null;
        longitude: Prisma.Decimal | null;
        enterRadiusMeters: number;
        exitRadiusMeters: number;
      } | null;
    } | null,
    /** The circle for a property with none of its own, on the day being read: see `defaultCircleOn`. */
    circle: { enterRadiusMeters: number; exitRadiusMeters: number },
  ): DayFence | null {
    const at = propertyPosition(building);
    if (!building || !at) return null;
    return {
      id: building.id,
      ...at,
      enterRadiusMeters: building.geofence?.enterRadiusMeters ?? circle.enterRadiusMeters,
      exitRadiusMeters: building.geofence?.exitRadiusMeters ?? circle.exitRadiusMeters,
    };
  }

  /** The first day of the 30/40 circle, per organisation: written once, by a migration, so read once a process. */
  private readonly wideFrom = new Map<string, Promise<string | null>>();

  /**
   * The first day, in Texas, of the 30 m / 40 m circle for the organisation
   * (`Organization.wideCircleFrom`), or null when it has only ever had 30/40.
   *
   * Unreadable is null, which reads the day with 30/40, and is said in the log:
   * it is not cached, so the next reading asks again.
   */
  private wideCircleFrom(organizationId: string): Promise<string | null> {
    const known = this.wideFrom.get(organizationId);
    if (known) return known;
    const reading = Promise.resolve()
      .then(() =>
        this.prisma.organization.findUnique({ where: { id: organizationId }, select: { wideCircleFrom: true } }),
      )
      .then((row) => (row?.wideCircleFrom ? row.wideCircleFrom.toISOString().slice(0, 10) : null))
      .catch((error: unknown) => {
        this.wideFrom.delete(organizationId);
        this.logger.warn(`Could not read when the 30/40 circle began: ${error instanceof Error ? error.message : error}`);
        return null;
      });
    this.wideFrom.set(organizationId, reading);
    return reading;
  }

  private async fixesIn(
    organizationId: string,
    technicianId: string,
    from: Date,
    to: Date,
  ): Promise<SegmentFix[]> {
    const pings = await this.prisma.technicianLocationPing.findMany({
      where: {
        organizationId,
        technicianId,
        recordedAt: { gte: from, lt: to },
        // The engine gates on accuracy itself, and far more tightly. This only
        // keeps the obviously useless out of the query.
        OR: [{ accuracyMeters: null }, { accuracyMeters: { lte: MAX_USEFUL_ACCURACY_M } }],
      },
      select: { latitude: true, longitude: true, accuracyMeters: true, recordedAt: true },
      orderBy: { recordedAt: 'asc' },
    });
    return pings.map((ping) => ({
      latitude: Number(ping.latitude),
      longitude: Number(ping.longitude),
      accuracyMeters: ping.accuracyMeters,
      at: ping.recordedAt.getTime(),
    }));
  }
}
