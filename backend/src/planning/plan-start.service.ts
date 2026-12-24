import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  DriveTimeSource,
  InspectionStatus,
  InspectionType,
  Prisma,
  TbpPlanStatus,
  TbpStopStatus,
} from '@prisma/client';
import {
  plannedVisitDaysOfQuarter,
  planStartRange,
  type Quarter,
  quarterFirstDay,
  quarterLabel,
  workingDaysOfQuarter,
} from '@texasrenters/shared';

import { TechnicianSkillsService } from '../admin/technician-skills.service';
import { auditActor, type AuthenticatedUser } from '../common/auth';
import { businessDate, businessInstant } from '../common/business-day';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { DAY_STARTS_AT, QuarterPlannerService } from './quarter-planner.service';

/** Where the console asks for the plan to start, and on which days of the week. */
export interface PlanStartRequest {
  /** `YYYY-MM-DD`. Left out of a preview: the plan's first day, or the next visit day once that has gone by. */
  startsOn?: string;
  /** Visit on Mondays too. Left out: whatever the plan says. */
  useMondays?: boolean;
}

interface Tally {
  days: number;
  visits: number;
}

/** What starting on a day would do to the plan, before anything moves. */
export interface PlanStartPreview {
  startsOn: string;
  useMondays: boolean;
  /** The days the plan may start on: from today, or a published quarter's own first, to the quarter's last. */
  earliest: string;
  latest: string;
  /** The technician-days still to be booked, and the visits on them. */
  days: number;
  visits: number;
  /** The first and last of those days now. Null when there are none. */
  currentFirst: string | null;
  currentLast: string | null;
  /** The first and last of them from this start. */
  first: string | null;
  last: string | null;
  /** Technician-days that change their date. */
  moved: number;
  /** Visits on a day that has gone by, which nobody can be sent to on it. */
  gone: number;
  /** Technician-days left on their date: built around a move-out, placed by hand, or with a visit booked. */
  kept: { moveOuts: number; placedByHand: number; booked: number };
  /** What has no day left before the quarter ends. Anything here, and the plan does not move. */
  unfit: Tally;
  /** The latest start every day fits from, and the same with visits on Mondays. Null when none does. */
  latestStart: string | null;
  latestStartWithMondays: string | null;
  /** Other inspections the same technicians already have on the plan's days from this start. */
  alreadyBooked: Tally;
  /** Visits given a day and no technician, in nobody's day, and how many of them move. */
  withoutTechnician: { visits: number; moved: number };
}

export interface PlanStartMoved {
  planId: string;
  moved: number;
  days: number;
  visits: number;
  first: string | null;
  last: string | null;
}

/** A technician's day, as a slide sees it. */
interface SlideDay {
  date: string;
  technicianId: string;
}

/** A technician's day of visits nobody is booked for yet. */
interface PendingDay extends SlideDay {
  visits: number;
  /** Visits the planner has placed, the only ones a day is measured from. */
  planned: number;
  types: Set<InspectionType>;
  /** A coordinator chose the day and the technician of a visit on it. */
  placedByHand: boolean;
  /** Built around a move-out or a move-in booked that day. */
  anchored: boolean;
  /** Timed against that morning's traffic, so the time is that morning's only. */
  timedByTraffic: boolean;
}

/** Visits given a date and no technician yet: publishing books them on it, for nobody. */
interface LooseVisits {
  date: string;
  visits: number;
}

interface DayMove<Day extends SlideDay> {
  day: Day;
  to: string;
}

interface Layout {
  moves: DayMove<PendingDay>[];
  kept: PendingDay[];
  /** The visits in nobody's day that the start has passed, and the date each goes to. */
  loose: (LooseVisits & { to: string })[];
  unfit: Tally;
}

/** Everything a slide is worked out from, read once and asked about many starts. */
interface PlanState {
  quarter: Quarter;
  status: TbpPlanStatus;
  holidays: string[];
  /** The plan's own first day, or null for the quarter's. */
  startsOn: string | null;
  useMondays: boolean;
  today: string;
  earliest: string;
  latest: string;
  pending: PendingDay[];
  loose: LooseVisits[];
  /** Days with a booked visit and others still waiting: none of them moves. */
  bookedDays: number;
  /** Technician-days no day may be put on, as `technician|date`. */
  taken: Set<string>;
  /** Who may do each kind of visit on each working day, as `technician|date`. */
  qualified: Map<InspectionType, Set<string>>;
  /** The technicians' other inspections, as they are on the calendar. */
  others: SlideDay[];
}

/** Not booked yet: the visits publishing would still make real. */
const PENDING = [TbpStopStatus.PLANNED, TbpStopStatus.BLOCKED, TbpStopStatus.FAILED] as const;

/** A large quarter writes a few hundred rows one after another; Prisma's own five seconds is for less. */
const TRANSACTION = { maxWait: 5_000, timeout: 20_000 } as const;

const MOVES: readonly InspectionType[] = [InspectionType.MOVE_OUT, InspectionType.MOVE_IN];

const at = (date: string) => new Date(`${date}T00:00:00.000Z`);
const dateOf = (value: Date) => value.toISOString().slice(0, 10);
const keyOf = (technicianId: string, date: string) => `${technicianId}|${date}`;
const later = (one: string, other: string) => (one > other ? one : other);
const visitsOn = (days: readonly { visits: number }[]) =>
  days.reduce((total, day) => total + day.visits, 0);

/** "1 day", "45 days": a count as a message says it. */
const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;

/** A real calendar day written `YYYY-MM-DD`, which 30 February is not. */
function isCalendarDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = at(value);
  return !Number.isNaN(day.getTime()) && dateOf(day) === value;
}

/**
 * Days put one after another on the days open, in the order they were in.
 *
 * Everybody out on the same date stays out together on one date -- the office
 * reads the calendar a crew-day at a time -- so a date only one of them can take
 * is passed over by all. What is left when the open days run out is `unfit`.
 */
export function slideDays<Day extends SlideDay>(
  days: readonly Day[],
  openDays: readonly string[],
  canTake: (day: Day, date: string) => boolean,
): { moves: DayMove<Day>[]; unfit: Day[] } {
  const byDate = new Map<string, Day[]>();
  for (const day of days) byDate.set(day.date, [...(byDate.get(day.date) ?? []), day]);
  const moves: DayMove<Day>[] = [];
  const unfit: Day[] = [];
  let next = 0;
  for (const date of [...byDate.keys()].sort()) {
    const together = byDate.get(date)!;
    while (next < openDays.length && !together.every((day) => canTake(day, openDays[next]!)))
      next += 1;
    const to = openDays[next];
    if (to === undefined) {
      unfit.push(...together);
      continue;
    }
    moves.push(...together.map((day) => ({ day, to })));
    next += 1;
  }
  return { moves, unfit };
}

/**
 * Moving the first day of a quarter's plan (the office, 2026-12-19: "we should
 * have a full control to the date like for example we wanted to move the date
 * start, it should have no problem").
 *
 * Publishing booked every visit on the day the draft was built with, a start
 * that had gone by included, and the only way to another was a rebuild, which
 * groups the visits again. This keeps what was reviewed -- which visits are on a
 * day, their order and whose day it is -- and changes the dates alone: the days
 * go one after another onto the visit days from the new start.
 *
 * What stays on its date, unless the new start is past it:
 * - a day built around a move-out or a move-in, which is booked for that date;
 * - a day a coordinator placed by hand;
 * - a visit given a date and no technician, which is in nobody's day. Passed, it
 *   goes where the day after it went, and never takes a visit day to itself.
 * A booked visit never moves here, nor what shares its day: an inspection is
 * re-dated from its own page, or by a rebuild that says it moves booked visits.
 *
 * Billed calls: none to look, however many dates are tried, and none to move --
 * the road between a day's properties is the same on another date. Except for a
 * day that leaves its move-out behind: one Mapbox matrix each, because it no
 * longer drives there.
 */
@Injectable()
export class PlanStartService {
  private readonly logger = new Logger(PlanStartService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TechnicianSkillsService) private readonly skills: TechnicianSkillsService,
    @Inject(QuarterPlannerService) private readonly planner: QuarterPlannerService,
  ) {}

  /** What starting on a day would do. Reads only. */
  async preview(
    organizationId: string,
    planId: string,
    request: PlanStartRequest,
  ): Promise<PlanStartPreview> {
    const state = await this.read(organizationId, planId);
    const useMondays = request.useMondays ?? state.useMondays;
    const startsOn =
      request.startsOn === undefined
        ? usualStart(state, useMondays)
        : checkedStart(state, request.startsOn);
    const layout = layOut(state, startsOn, useMondays);
    const { first, last, landed } = spanOf(layout);
    const { pending } = state;
    const dates = pending.map((day) => day.date).sort();
    const already = state.others.filter((other) =>
      landed.has(keyOf(other.technicianId, other.date)),
    );
    return {
      startsOn,
      useMondays,
      earliest: state.earliest,
      latest: state.latest,
      days: pending.length,
      visits: visitsOn(pending),
      currentFirst: dates[0] ?? null,
      currentLast: dates[dates.length - 1] ?? null,
      first,
      last,
      moved: changed(layout).length,
      gone: visitsOn([...pending, ...state.loose].filter((day) => day.date < state.today)),
      kept: {
        moveOuts: layout.kept.filter((day) => day.anchored).length,
        placedByHand: layout.kept.filter((day) => day.placedByHand && !day.anchored).length,
        booked: state.bookedDays,
      },
      unfit: layout.unfit,
      latestStart: latestStart(state, false),
      latestStartWithMondays: latestStart(state, true),
      alreadyBooked: {
        days: new Set(already.map((other) => keyOf(other.technicianId, other.date))).size,
        visits: already.length,
      },
      withoutTechnician: { visits: visitsOn(state.loose), moved: visitsOn(layout.loose) },
    };
  }

  /**
   * Start the plan on a day, moving every day that moves or none of them.
   *
   * Each day is written only while it still holds the visits it was read with:
   * a visit moved by somebody else in the meantime stops the whole move, rather
   * than leaving a day's visits on two dates.
   */
  async move(
    user: AuthenticatedUser,
    planId: string,
    request: PlanStartRequest & { startsOn: string },
  ): Promise<PlanStartMoved> {
    const { organizationId } = user;
    const state = await this.read(organizationId, planId);
    if (state.status === TbpPlanStatus.PUBLISHING || state.status === TbpPlanStatus.CANCELLED)
      throw new ApplicationError(
        409,
        'PLAN_NOT_EDITABLE',
        state.status === TbpPlanStatus.PUBLISHING
          ? 'This quarter is being published. Its start can be moved once that has finished.'
          : 'This plan was cancelled, so its days stay where they are.',
      );
    const startsOn = checkedStart(state, request.startsOn);
    const useMondays = request.useMondays ?? state.useMondays;
    const layout = layOut(state, startsOn, useMondays);
    if (layout.unfit.days > 0) throw doesNotFit(state, layout.unfit, useMondays);

    const { first, last } = spanOf(layout);
    const moves = changed(layout);
    const result = {
      planId,
      moved: moves.length,
      days: state.pending.length,
      visits: visitsOn(state.pending),
      first,
      last,
    };
    if (layout.loose.length === 0 && isWhereItStarts(state, startsOn, useMondays)) return result;

    const leftAnchor = moves.filter(({ day }) => day.anchored);
    const draft = state.status === TbpPlanStatus.DRAFT;
    const from = [...state.pending, ...state.loose].map((day) => day.date).sort()[0] ?? null;
    // The date is no longer one somebody chose: kept as theirs, the next build
    // would hold the visit on it for good.
    const onto = (to: string) => ({ scheduledOn: at(to), scheduleOverriddenAt: null });
    const waiting = { planId, organizationId, inspectionId: null, status: { in: [...PENDING] } };
    try {
      await this.prisma.$transaction(async (tx) => {
        // First, and only from the status it was read in: publishing takes the
        // plan with the same kind of write, so one of the two waits and finds
        // the other has been.
        const { count } = await tx.tbpQuarterPlan.updateMany({
          where: { id: planId, organizationId, status: state.status },
          data: {
            useMondays,
            // A published quarter keeps its own start: its weeks and its
            // Mondays are counted from it, and days of it have been visited.
            ...(draft
              ? { startsOn: startsOn === quarterFirstDay(state.quarter) ? null : at(startsOn) }
              : {}),
          },
        });
        if (count !== 1) throw changedMeanwhile();

        for (const { day, to } of inWritingOrder(moves)) {
          const { technicianId } = day;
          const stops = await tx.tbpQuarterPlanStop.updateMany({
            where: { ...waiting, assignedTechnicianId: technicianId, scheduledOn: at(day.date) },
            data: onto(to),
          });
          if (stops.count !== day.visits) throw changedMeanwhile();
          await tx.tbpQuarterPlanDay.updateMany({
            where: { planId, organizationId, technicianId, date: at(day.date) },
            data: {
              date: at(to),
              // The start has passed the date the office chose for it.
              dateChosen: false,
              // Timed against one morning's traffic, the day still says which,
              // and is measured again the next time anything measures it.
              ...(day.timedByTraffic
                ? {}
                : { departureAssumedAt: businessInstant(to, DAY_STARTS_AT) }),
              ...(day.timedByTraffic || day.anchored ? { measuredFor: null } : {}),
            },
          });
          if (day.anchored)
            await tx.tbpQuarterPlanAnchor.deleteMany({
              where: { planId, organizationId, technicianId, date: at(day.date) },
            });
        }
        for (const { date, visits, to } of layout.loose) {
          const stops = await tx.tbpQuarterPlanStop.updateMany({
            where: { ...waiting, assignedTechnicianId: null, scheduledOn: at(date) },
            data: onto(to),
          });
          if (stops.count !== visits) throw changedMeanwhile();
        }
        await this.checkNobodyJoined(tx, organizationId, planId, moves);

        await tx.auditLog.create({
          data: {
            organizationId,
            ...auditActor(user),
            action: 'TBP_PLAN_START_MOVED',
            entityType: 'TbpQuarterPlan',
            entityId: planId,
            metadata: {
              quarter: quarterLabel(state.quarter),
              startsOn,
              useMondays,
              previousStartsOn: state.startsOn ?? quarterFirstDay(state.quarter),
              previousUseMondays: state.useMondays,
              from,
              to: first,
              days: moves.length,
              visits: visitsOn([...moves.map(({ day }) => day), ...layout.loose]),
            },
          },
        });
      }, TRANSACTION);
    } catch (error) {
      // A day somebody else gave the plan since it was read, on a date one of these was going to.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw changedMeanwhile();
      throw error;
    }
    this.logger.log({
      event: 'tbp_plan_start_moved',
      organizationId,
      planId,
      quarter: quarterLabel(state.quarter),
      startsOn,
      useMondays,
      days: moves.length,
      remeasured: leftAnchor.length,
    });

    // They no longer drive to the move-out they were built around. The dates
    // are saved by now, so a road that cannot be read is not a move that failed:
    // the day keeps its old drive until something measures it again.
    const remeasure = leftAnchor.filter(({ day }) => day.planned > 0);
    if (remeasure.length > 0)
      try {
        await this.planner.measureDays(
          organizationId,
          planId,
          remeasure.map(({ day, to }) => ({ date: to, technicianId: day.technicianId })),
        );
      } catch (error) {
        this.logger.warn({
          event: 'tbp_plan_start_not_remeasured',
          organizationId,
          planId,
          days: remeasure.length,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    return result;
  }

  /**
   * Nobody put a visit on a day these were going to while they were moving: the
   * two would be one day of twice the visits, which no unique index refuses.
   */
  private async checkNobodyJoined(
    tx: Prisma.TransactionClient,
    organizationId: string,
    planId: string,
    moves: readonly DayMove<PendingDay>[],
  ): Promise<void> {
    if (moves.length === 0) return;
    const expected = new Map(moves.map(({ day, to }) => [keyOf(day.technicianId, to), day.visits]));
    const stops = await tx.tbpQuarterPlanStop.findMany({
      where: {
        planId,
        organizationId,
        assignedTechnicianId: { not: null },
        scheduledOn: { in: [...new Set(moves.map(({ to }) => to))].map(at) },
        status: { not: TbpStopStatus.EXCLUDED },
      },
      select: { scheduledOn: true, assignedTechnicianId: true },
    });
    const found = new Map<string, number>();
    for (const stop of stops) {
      const key = keyOf(stop.assignedTechnicianId!, dateOf(stop.scheduledOn!));
      found.set(key, (found.get(key) ?? 0) + 1);
    }
    for (const [key, visits] of expected) if (found.get(key) !== visits) throw changedMeanwhile();
  }

  /** The plan as it stands, with what its days have to go around. */
  private async read(organizationId: string, planId: string): Promise<PlanState> {
    const plan = await this.prisma.tbpQuarterPlan.findFirst({
      where: { id: planId, organizationId },
      select: {
        status: true,
        quarterYear: true,
        quarterNumber: true,
        holidays: true,
        startsOn: true,
        useMondays: true,
        jobberUnassigned: true,
      },
    });
    if (!plan) throw new ApplicationError(404, 'PLAN_NOT_FOUND', 'This plan does not exist.');
    const quarter: Quarter = {
      year: plan.quarterYear,
      quarter: plan.quarterNumber as Quarter['quarter'],
    };
    const today = businessDate();
    const startsOn = plan.startsOn ? dateOf(plan.startsOn) : null;
    const range = planStartRange(quarter);
    const earliest = later(
      today,
      plan.status === TbpPlanStatus.DRAFT ? range.earliest : (startsOn ?? quarterFirstDay(quarter)),
    );
    const { latest } = range;

    const [stops, dayRows, anchors] = await Promise.all([
      this.prisma.tbpQuarterPlanStop.findMany({
        where: {
          planId,
          organizationId,
          scheduledOn: { not: null },
          status: { not: TbpStopStatus.EXCLUDED },
        },
        select: {
          status: true,
          inspectionId: true,
          inspectionType: true,
          scheduledOn: true,
          assignedTechnicianId: true,
          scheduleOverriddenAt: true,
          technicianOverriddenAt: true,
        },
      }),
      this.prisma.tbpQuarterPlanDay.findMany({
        where: { planId, organizationId },
        select: { date: true, technicianId: true, durationSource: true, dateChosen: true },
      }),
      this.prisma.tbpQuarterPlanAnchor.findMany({
        where: { planId, organizationId },
        select: { date: true, technicianId: true },
      }),
    ]);

    const anchored = new Set(
      anchors.map((anchor) => keyOf(anchor.technicianId, dateOf(anchor.date))),
    );
    const timedByTraffic = new Set(
      dayRows
        .filter((day) => day.durationSource === DriveTimeSource.GOOGLE_TRAFFIC_AWARE)
        .map((day) => keyOf(day.technicianId, dateOf(day.date))),
    );
    // On the date the office chose for its group (2026-12-24): a day placed by hand.
    const chosen = new Set(
      dayRows.filter((day) => day.dateChosen).map((day) => keyOf(day.technicianId, dateOf(day.date))),
    );
    const booked = new Set<string>();
    const waiting = new Map<string, PendingDay>();
    const loose = new Map<string, LooseVisits>();
    for (const stop of stops) {
      const date = dateOf(stop.scheduledOn!);
      // A visit with its inspection is booked; one in Jobber's Unscheduled list
      // that was given a day was given that day by a person.
      const isBooked =
        Boolean(stop.inspectionId) || !(PENDING as readonly TbpStopStatus[]).includes(stop.status);
      const technicianId = stop.assignedTechnicianId;
      if (!technicianId) {
        if (!isBooked) loose.set(date, { date, visits: (loose.get(date)?.visits ?? 0) + 1 });
        continue;
      }
      const key = keyOf(technicianId, date);
      if (isBooked) {
        booked.add(key);
        continue;
      }
      const day = waiting.get(key) ?? {
        date,
        technicianId,
        visits: 0,
        planned: 0,
        types: new Set<InspectionType>(),
        placedByHand: chosen.has(key),
        anchored: anchored.has(key),
        timedByTraffic: timedByTraffic.has(key),
      };
      day.visits += 1;
      if (stop.status === TbpStopStatus.PLANNED) day.planned += 1;
      day.types.add(stop.inspectionType ?? InspectionType.OCCUPIED);
      day.placedByHand ||= Boolean(stop.scheduleOverriddenAt && stop.technicianOverriddenAt);
      waiting.set(key, day);
    }
    const pending = [...waiting].filter(([key]) => !booked.has(key)).map(([, day]) => day);

    const technicianIds = [...new Set(pending.map((day) => day.technicianId))];
    // A quarter sent out to nobody has day groups, not people: nobody's calendar is in its way.
    const calendar =
      plan.jobberUnassigned || technicianIds.length === 0
        ? []
        : await this.prisma.inspection.findMany({
            where: {
              organizationId,
              status: { not: InspectionStatus.CANCELLED },
              scheduledAt: { gte: at(earliest), lte: at(latest) },
              assignments: { some: { isCurrent: true, technicianId: { in: technicianIds } } },
            },
            select: {
              inspectionType: true,
              scheduledAt: true,
              assignments: { where: { isCurrent: true }, select: { technicianId: true }, take: 1 },
              tbpPlanStop: { select: { planId: true } },
            },
          });
    const inspections = calendar.flatMap((inspection) => {
      const technicianId = inspection.assignments[0]?.technicianId;
      return technicianId
        ? [
            {
              date: dateOf(inspection.scheduledAt),
              technicianId,
              isMove: MOVES.includes(inspection.inspectionType),
              ofThisPlan: inspection.tbpPlanStop?.planId === planId,
            },
          ]
        : [];
    });

    const waitingKeys = new Set(pending.map((day) => keyOf(day.technicianId, day.date)));
    const taken = new Set([
      ...booked,
      ...dayRows
        .map((day) => keyOf(day.technicianId, dateOf(day.date)))
        .filter((key) => !waitingKeys.has(key)),
      ...inspections.filter((one) => one.isMove).map((one) => keyOf(one.technicianId, one.date)),
    ]);

    return {
      quarter,
      status: plan.status,
      holidays: plan.holidays,
      startsOn,
      useMondays: plan.useMondays,
      today,
      earliest,
      latest,
      pending,
      loose: [...loose.values()],
      bookedDays: [...waiting.keys()].filter((key) => booked.has(key)).length,
      taken,
      qualified: await this.qualified(
        organizationId,
        pending,
        workingDaysOfQuarter(quarter, plan.holidays, earliest),
      ),
      others: inspections.filter((one) => !one.isMove && !one.ofThisPlan),
    };
  }

  /** Who may do each kind of visit on each day: a certificate that lapses takes away the days after it. */
  private async qualified(
    organizationId: string,
    pending: readonly PendingDay[],
    dates: readonly string[],
  ) {
    const types = [...new Set(pending.flatMap((day) => [...day.types]))];
    const qualified = new Map<InspectionType, Set<string>>();
    for (const type of types) {
      const calendar = await this.skills.qualificationCalendar(organizationId, type, dates.map(at));
      qualified.set(
        type,
        new Set(
          [...calendar].flatMap(([date, people]) =>
            people.map((person) => keyOf(person.technicianId, date)),
          ),
        ),
      );
    }
    return qualified;
  }
}

/**
 * The visit days from a start. A draft's plan starts there, so its Mondays are
 * kept free from its second week; a published quarter's are counted from its own
 * first day, as they were when its booked days were laid out.
 */
function openDaysFrom(state: PlanState, startsOn: string, useMondays: boolean): string[] {
  const planStart = state.status === TbpPlanStatus.DRAFT ? startsOn : state.startsOn;
  const days = (useMondays ? workingDaysOfQuarter : plannedVisitDaysOfQuarter)(
    state.quarter,
    state.holidays,
    planStart,
  );
  return days.filter((date) => date >= startsOn && date >= state.today);
}

/** Whether starting here is how the plan is already: its first day, or a day off before it. */
function isWhereItStarts(state: PlanState, startsOn: string, useMondays: boolean): boolean {
  const first = state.pending.map((day) => day.date).sort()[0];
  if (first === undefined || useMondays !== state.useMondays || first < state.today) return false;
  return startsOn === first || openDaysFrom(state, startsOn, useMondays)[0] === first;
}

/** Where every day goes from a start. */
function layOut(state: PlanState, startsOn: string, useMondays: boolean): Layout {
  // Asked for the start it has: a gap in it is somebody's, and is not closed up.
  if (isWhereItStarts(state, startsOn, useMondays))
    return withLoose(state, startsOn, useMondays, [], [...state.pending], []);
  const stays = (day: PendingDay) => (day.anchored || day.placedByHand) && day.date >= startsOn;
  const kept = state.pending.filter(stays);
  const taken = new Set([...state.taken, ...kept.map((day) => keyOf(day.technicianId, day.date))]);
  const { moves, unfit } = slideDays(
    state.pending.filter((day) => !stays(day)),
    openDaysFrom(state, startsOn, useMondays),
    (day, date) => {
      const key = keyOf(day.technicianId, date);
      return !taken.has(key) && [...day.types].every((type) => state.qualified.get(type)?.has(key));
    },
  );
  return withLoose(state, startsOn, useMondays, moves, kept, unfit);
}

/** The visits in nobody's day beside the days: the start has passed them, so each goes where the day after it did. */
function withLoose(
  state: PlanState,
  startsOn: string,
  useMondays: boolean,
  moves: DayMove<PendingDay>[],
  kept: PendingDay[],
  unfit: PendingDay[],
): Layout {
  const passed = state.loose.filter(({ date }) => date < startsOn);
  const firstOpen = passed.length > 0 ? openDaysFrom(state, startsOn, useMondays)[0] : undefined;
  const placed = passed.map((visit) => ({
    ...visit,
    to: moves.find(({ day }) => day.date >= visit.date)?.to ?? firstOpen,
  }));
  const left = placed.filter(({ to }) => to === undefined);
  return {
    moves,
    kept,
    loose: placed.flatMap(({ to, ...visit }) => (to === undefined ? [] : [{ ...visit, to }])),
    unfit: { days: unfit.length + left.length, visits: visitsOn([...unfit, ...left]) },
  };
}

/** The days a layout gives another date: one put back where it was has not moved. */
const changed = (layout: Layout) => layout.moves.filter(({ day, to }) => to !== day.date);

/** The first and last day of a layout, and every technician-day in it. */
function spanOf(layout: Layout) {
  const days = [
    ...layout.kept.map((day) => ({ technicianId: day.technicianId, date: day.date })),
    ...layout.moves.map(({ day, to }) => ({ technicianId: day.technicianId, date: to })),
  ];
  const dates = days.map((day) => day.date).sort();
  return {
    first: dates[0] ?? null,
    last: dates[dates.length - 1] ?? null,
    landed: new Set(days.map((day) => keyOf(day.technicianId, day.date))),
  };
}

/** The latest start that leaves no day over. */
function latestStart(state: PlanState, useMondays: boolean): string | null {
  const candidates = workingDaysOfQuarter(state.quarter, state.holidays, state.earliest);
  for (const date of candidates.reverse())
    if (layOut(state, date, useMondays).unfit.days === 0) return date;
  return null;
}

/** The plan's first day, or the next visit day after today when that has gone by. */
function usualStart(state: PlanState, useMondays: boolean): string {
  const first = state.pending.map((day) => day.date).sort()[0];
  if (first !== undefined && first >= state.today) return first;
  if (first === undefined) return state.earliest;
  const days = (useMondays ? workingDaysOfQuarter : plannedVisitDaysOfQuarter)(
    state.quarter,
    state.holidays,
    state.startsOn,
  );
  return days.find((date) => date > state.today && date >= state.earliest) ?? state.earliest;
}

function checkedStart(state: PlanState, startsOn: string): string {
  if (isCalendarDay(startsOn) && startsOn >= state.earliest && startsOn <= state.latest)
    return startsOn;
  const quarter = quarterLabel(state.quarter);
  throw new ApplicationError(
    422,
    'INVALID_PLAN_START',
    state.earliest > state.latest
      ? `${quarter} has ended, so its days cannot be moved.`
      : `${quarter} can start from ${state.earliest} to ${state.latest}.`,
  );
}

/**
 * Days in an order that never puts one where another still is: a technician has
 * one row for each date, checked as each is written. Those going later from the
 * last back, then those going earlier from the first on -- they keep their
 * order, so nobody's later day is in an earlier one's way.
 */
function inWritingOrder(moves: readonly DayMove<PendingDay>[]): DayMove<PendingDay>[] {
  const byDate = [...moves].sort((one, other) => one.day.date.localeCompare(other.day.date));
  return [
    ...byDate.filter(({ day, to }) => to > day.date).reverse(),
    ...byDate.filter(({ day, to }) => to < day.date),
  ];
}

function doesNotFit(state: PlanState, unfit: Tally, useMondays: boolean): ApplicationError {
  const fits = latestStart(state, useMondays);
  const withMondays = useMondays ? null : latestStart(state, true);
  const choices = [
    ...(fits ? [`The latest start that fits is ${fits}.`] : []),
    ...(withMondays && withMondays !== fits
      ? [`With visits on Mondays too it is ${withMondays}.`]
      : []),
  ];
  return new ApplicationError(
    422,
    'PLAN_DAYS_DO_NOT_FIT',
    [
      `${counted(unfit.days, 'day')} (${counted(unfit.visits, 'visit')}) would have no day left by ${state.latest}, the end of ${quarterLabel(state.quarter)}.`,
      ...(choices.length
        ? choices
        : [
            'No start leaves room for every day: rebuild the plan with more technicians or more visits a day.',
          ]),
    ].join(' '),
  );
}

const changedMeanwhile = () =>
  new ApplicationError(
    409,
    'PLAN_CHANGED',
    'This plan was changed while its days were being moved, so nothing was moved. Reload the page and try again.',
  );
