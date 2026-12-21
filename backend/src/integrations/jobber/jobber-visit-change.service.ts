import { Inject, Injectable } from '@nestjs/common';
import { JobberOutboundStatus, JobberVisitChangeMode, JobberVisitImportStatus, UserRole, type Prisma } from '@prisma/client';
import {
  JOBBER_VISIT_CHANGE_KINDS,
  JOBBER_VISIT_CHANGE_SCHEMAS,
  jobberVisitReorderSchema,
  type JobberPerson,
  type JobberVisitChangeKind,
  type JobberVisitEditable,
} from '@texasrenters/shared';

import type { AuthenticatedUser } from '../../common/auth';
import { ApplicationError } from '../../common/errors';
import { PrismaService } from '../../common/prisma.service';
import { guardedTeamOf, layChanges, liveGuardProblem, pendingOf, scheduleOf, type StoredVisitChange } from './jobber-visit-change';
import { getJobberConfig } from './jobber.config';
import { jobberVisitSchema, type JobberVisit } from './jobber.schemas';

/** How long somebody stays in the team picker after Jobber last had them on a visit. */
const PERSON_SEEN_DAYS = 90;

/**
 * The office's changes to a Jobber visit, made in the Schedule's windows
 * (2026-12-01). The only writer of `JobberVisitChange` besides the worker that
 * sends the live ones.
 *
 * Nothing here calls Jobber, and nothing here touches an inspection. In `test`
 * a change is a row the Schedule lays over Jobber's copy and nothing else: no
 * technician's phone, email or route hears of it, and no worker will ever send
 * it. In `live` the same row is queued for the worker, and the visit read back
 * from Jobber afterwards is what moves an inspection -- by the sync's own
 * rules, as if the office had made the change in Jobber.
 */
@Injectable()
export class JobberVisitChangeService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** A change of one kind to one visit: the whole new value, replacing any earlier one. */
  async request(user: AuthenticatedUser, jobberVisitId: string, kind: JobberVisitChangeKind, body: unknown) {
    const mode = this.requireMode();
    const parsed = JOBBER_VISIT_CHANGE_SCHEMAS[kind].safeParse(body ?? {});
    if (!parsed.success)
      throw new ApplicationError(
        400,
        'JOBBER_VISIT_CHANGE_INVALID',
        parsed.error.issues[0]?.message ?? 'That change is not valid.',
        parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      );
    const value = parsed.data as Record<string, unknown>;
    const visit = await this.storedVisit(user.organizationId, jobberVisitId);

    if (kind === 'DELETE' && visit.inspectionId)
      throw new ApplicationError(
        409,
        'JOBBER_VISIT_IS_AN_INSPECTION',
        'This visit is an inspection here. Cancel the inspection from its own page instead.',
      );
    // The sync deletes an inspection whose visit Jobber has on no day (2026-10-07), so a tick of Schedule
    // later would delete one. The office chose, 2026-12-21: it is for other visits only.
    if (kind === 'SCHEDULE' && value.later === true && visit.inspectionId)
      throw new ApplicationError(
        409,
        'JOBBER_VISIT_IS_AN_INSPECTION',
        'This visit is an inspection here, and an inspection has to be on a day. Move it to another day, or cancel it from its own page.',
      );
    if (kind === 'COMPLETE' && value.completed === false && mode === JobberVisitChangeMode.LIVE)
      throw new ApplicationError(409, 'JOBBER_VISIT_REOPEN_IN_JOBBER', 'Open a completed visit again in Jobber.');
    let nextTeam: Array<{ id: string; email: string | null }> | null = null;
    if (kind === 'TEAM') {
      const people = new Map((await this.people(user.organizationId)).map((person) => [person.jobberUserId, person]));
      const unknown = (value.jobberUserIds as string[]).filter((id) => !people.has(id));
      if (unknown.length)
        throw new ApplicationError(400, 'JOBBER_PERSON_UNKNOWN', 'Somebody chosen is not a person Jobber has put on a visit.');
      nextTeam = (value.jobberUserIds as string[]).map((id) => ({ id, email: people.get(id)?.email ?? null }));
    }
    // A first live test is for the people named and nobody else (2026-12-02): refused
    // here, before anything is queued, and again by the worker before anything is sent.
    if (mode === JobberVisitChangeMode.LIVE) this.requireGuard(kind, visit.payload, nextTeam);

    const before = await this.changes(user.organizationId, [jobberVisitId], mode);
    await this.prisma.$transaction(async (tx) => {
      const identity = { organizationId: user.organizationId, jobberVisitId, kind, mode };
      await tx.jobberVisitChange.upsert({
        where: { organizationId_jobberVisitId_kind_mode: identity },
        create: { ...identity, value: value as Prisma.InputJsonValue, requestedById: user.id },
        update: {
          value: value as Prisma.InputJsonValue,
          requestedById: user.id,
          status: JobberOutboundStatus.PENDING,
          attempts: 0,
          nextAttemptAt: new Date(),
          lastError: null,
          sentAt: null,
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId: user.organizationId,
          actorUserId: user.id,
          action: 'SCHEDULE_VISIT_CHANGE_REQUESTED',
          entityType: 'JobberVisit',
          entityId: jobberVisitId,
          metadata: {
            kind,
            mode,
            value,
            replaced: before.find((change) => change.kind === kind)?.value ?? null,
            inspectionId: visit.inspectionId,
          } as Prisma.InputJsonValue,
        },
      });
    });
    return { kind, mode: mode === JobberVisitChangeMode.TEST ? 'test' : 'live', queued: mode === JobberVisitChangeMode.LIVE };
  }

  /**
   * A card dragged up or down a person's Anytime list (2026-12-04): each visit
   * whose place changed, with its whole new place, as an ORDER change, audited.
   * All of them or none: half a day's order is no order.
   *
   * Kept here and never sent, in `test` and `live` alike (2026-12-05): Jobber's
   * API refused the first one, having no way to give a visit a new place. So
   * nothing here calls Jobber, no worker sends it, and the live guard -- which
   * is about what reaches Jobber -- does not apply. The switch still does: with
   * it off the Schedule changes nothing.
   */
  async reorder(user: AuthenticatedUser, body: unknown) {
    const mode = this.requireMode();
    const parsed = jobberVisitReorderSchema.safeParse(body ?? {});
    if (!parsed.success)
      throw new ApplicationError(
        400,
        'JOBBER_VISIT_CHANGE_INVALID',
        parsed.error.issues[0]?.message ?? 'That order is not valid.',
        parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      );
    const { visits } = parsed.data;
    const ids = visits.map((visit) => visit.jobberVisitId);
    const stored = await Promise.all(ids.map((id) => this.storedVisit(user.organizationId, id)));
    const before = await this.changes(user.organizationId, ids, mode);
    await this.prisma.$transaction(async (tx) => {
      for (const [index, { jobberVisitId, order }] of visits.entries()) {
        const identity = { organizationId: user.organizationId, jobberVisitId, kind: 'ORDER' as const, mode };
        await tx.jobberVisitChange.upsert({
          where: { organizationId_jobberVisitId_kind_mode: identity },
          create: { ...identity, value: { order, over: stored[index]!.payload.overrideOrder ?? null }, requestedById: user.id },
          update: {
            value: { order, over: stored[index]!.payload.overrideOrder ?? null },
            requestedById: user.id,
            status: JobberOutboundStatus.PENDING,
            attempts: 0,
            nextAttemptAt: new Date(),
            lastError: null,
            sentAt: null,
          },
        });
        await tx.auditLog.create({
          data: {
            organizationId: user.organizationId,
            actorUserId: user.id,
            action: 'SCHEDULE_VISIT_CHANGE_REQUESTED',
            entityType: 'JobberVisit',
            entityId: jobberVisitId,
            metadata: {
              kind: 'ORDER',
              mode,
              value: { order },
              replaced:
                before.find((change) => change.jobberVisitId === jobberVisitId && change.kind === 'ORDER')?.value ??
                // Not changed here before: what Jobber had it at.
                { order: stored[index]!.payload.overrideOrder ?? null },
              inspectionId: stored[index]!.inspectionId,
            } as Prisma.InputJsonValue,
          },
        });
      }
    });
    return {
      visits: visits.length,
      mode: mode === JobberVisitChangeMode.TEST ? ('test' as const) : ('live' as const),
      // Never queued: the order is this app's own.
      queued: false,
    };
  }

  /** "Use Jobber's": the office's change of one kind taken back, sent or not. */
  async withdraw(user: AuthenticatedUser, jobberVisitId: string, kind: JobberVisitChangeKind) {
    const mode = this.requireMode();
    await this.storedVisit(user.organizationId, jobberVisitId);
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.jobberVisitChange.deleteMany({
        where: {
          organizationId: user.organizationId,
          jobberVisitId,
          kind,
          mode,
          // One already sent is Jobber's copy now; there is nothing to take back.
          status: { not: JobberOutboundStatus.SENT },
        },
      });
      if (count)
        await tx.auditLog.create({
          data: {
            organizationId: user.organizationId,
            actorUserId: user.id,
            action: 'SCHEDULE_VISIT_CHANGE_WITHDRAWN',
            entityType: 'JobberVisit',
            entityId: jobberVisitId,
            metadata: { kind, mode },
          },
        });
      return { withdrawn: count > 0 };
    });
  }

  /** A change Jobber refused, or the worker gave up on, queued again. Live only. */
  async retry(user: AuthenticatedUser, jobberVisitId: string, kind: JobberVisitChangeKind) {
    if (this.requireMode() !== JobberVisitChangeMode.LIVE)
      throw new ApplicationError(409, 'JOBBER_SCHEDULE_EDITS_TEST', 'A test change is not sent to Jobber.');
    // Whose visit it is now, not when the change was made: the worker checks the new team itself.
    const visit = await this.storedVisit(user.organizationId, jobberVisitId);
    this.requireGuard(kind === 'TEAM' ? 'DETAILS' : kind, visit.payload, null, kind === 'TEAM');
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.jobberVisitChange.updateMany({
        where: {
          organizationId: user.organizationId,
          jobberVisitId,
          kind,
          mode: JobberVisitChangeMode.LIVE,
          status: { in: [JobberOutboundStatus.FAILED, JobberOutboundStatus.ABANDONED] },
        },
        data: { status: JobberOutboundStatus.PENDING, attempts: 0, nextAttemptAt: new Date(), lastError: null },
      });
      if (!count) throw new ApplicationError(404, 'JOBBER_VISIT_CHANGE_NOT_FOUND', 'There is no refused change to send again.');
      await tx.auditLog.create({
        data: {
          organizationId: user.organizationId,
          actorUserId: user.id,
          action: 'SCHEDULE_VISIT_CHANGE_RETRIED',
          entityType: 'JobberVisit',
          entityId: jobberVisitId,
          metadata: { kind },
        },
      });
      return { queued: true };
    });
  }

  /** One visit as the Edit visit window opens on it. */
  async editable(organizationId: string, jobberVisitId: string): Promise<JobberVisitEditable> {
    const visit = await this.storedVisit(organizationId, jobberVisitId);
    const mode = this.mode();
    const [changes, people] = await Promise.all([
      mode ? this.changes(organizationId, [jobberVisitId], mode) : Promise.resolve([]),
      this.people(organizationId),
    ]);
    const byId = new Map(people.map((person) => [person.jobberUserId, person]));
    const laid = layChanges(visit.payload, changes, byId);
    return {
      jobberVisitId,
      title: laid.title?.trim() ?? '',
      instructions: laid.instructions ?? '',
      schedule: scheduleOf(laid),
      team: (laid.assignedUsers?.nodes ?? []).map(
        (node) =>
          byId.get(node.id) ?? {
            jobberUserId: node.id,
            name: node.name?.full?.trim() || node.email?.raw?.trim() || 'Somebody in Jobber',
            email: node.email?.raw?.trim().toLowerCase() || null,
          },
      ),
      completed: Boolean(laid.completedAt),
      inspectionId: visit.inspectionId,
      change: pendingOf(changes),
    };
  }

  /**
   * Who can be put on a visit: everyone Jobber has had on one the sync read in
   * the last 90 days. From the visits already stored -- no call to Jobber, and
   * the same source the worker already takes a person's Jobber id from.
   */
  async people(organizationId: string): Promise<JobberPerson[]> {
    return readJobberPeople(this.prisma, organizationId);
  }

  /**
   * The same people, each with the technician here that has their email
   * (2026-12-03): what lets a card dragged to a technician's column on the
   * Schedule be a change of Jobber's team. Matched as a new job's person is
   * (`jobberUserIdForEmail`): by email, and only when one person in Jobber has
   * it. One more read of this organization's own technicians; no call to Jobber.
   */
  async peopleWithTechnicians(organizationId: string): Promise<JobberPerson[]> {
    const people = await this.people(organizationId);
    const emails = [...new Set(people.flatMap((person) => (person.email ? [person.email] : [])))];
    if (!emails.length) return people.map((person) => ({ ...person, technicianId: null }));
    const technicians = await this.prisma.userProfile.findMany({
      where: {
        isActive: true,
        email: { in: emails, mode: 'insensitive' },
        memberships: { some: { organizationId, role: UserRole.INSPECTION_TECHNICIAN } },
      },
      select: { id: true, email: true },
    });
    const byEmail = new Map(technicians.map((technician) => [technician.email.trim().toLowerCase(), technician.id]));
    const shared = new Set(
      emails.filter((email) => people.filter((person) => person.email === email).length > 1),
    );
    return people.map((person) => ({
      ...person,
      technicianId: person.email && !shared.has(person.email) ? (byEmail.get(person.email) ?? null) : null,
    }));
  }

  /**
   * The changes the Schedule lays over these visits, oldest first: every test
   * change in `test`; in `live` the ones not sent yet, and a sent deletion --
   * Jobber has deleted that visit, and the stored copy stays until the next
   * full sync notices. Nothing when the switch is off.
   */
  async changes(
    organizationId: string,
    jobberVisitIds: readonly string[],
    mode: JobberVisitChangeMode | null = this.mode(),
  ): Promise<StoredVisitChange[]> {
    if (!mode || !jobberVisitIds.length) return [];
    const rows = await this.prisma.jobberVisitChange.findMany({
      where: {
        organizationId,
        mode,
        jobberVisitId: { in: [...jobberVisitIds] },
        OR: [{ status: { not: JobberOutboundStatus.SENT } }, { kind: 'DELETE' }],
      },
      orderBy: { updatedAt: 'asc' },
      select: { jobberVisitId: true, kind: true, mode: true, status: true, value: true, lastError: true, updatedAt: true },
    });
    return rows;
  }

  /** Visits the office moved onto a Texas day, which Jobber's copy still has elsewhere. */
  async movedOnto(organizationId: string, date: string): Promise<string[]> {
    const mode = this.mode();
    if (!mode) return [];
    const rows = await this.prisma.jobberVisitChange.findMany({
      where: {
        organizationId,
        mode,
        kind: 'SCHEDULE',
        status: { not: JobberOutboundStatus.SENT },
        value: { path: ['startDate'], equals: date },
      },
      select: { jobberVisitId: true },
    });
    return rows.map((row) => row.jobberVisitId);
  }

  /**
   * Refuses a live change the guard does not allow (JOBBER_SCHEDULE_EDITS_LIVE_ONLY).
   * `orNobodyOn`: a refused team change sent again, whose visit may have nobody on it.
   */
  private requireGuard(
    kind: JobberVisitChangeKind,
    visit: JobberVisit,
    nextTeam: Array<{ id: string; email: string | null }> | null,
    orNobodyOn = false,
  ) {
    const only = getJobberConfig().scheduleEditsLiveOnly;
    const team = guardedTeamOf(visit);
    if (orNobodyOn && only.length && team.length === 0) return;
    const problem = liveGuardProblem(only, kind, team, nextTeam);
    if (problem) throw new ApplicationError(409, 'JOBBER_SCHEDULE_EDITS_GUARDED', problem);
  }

  /** The mode changes are made and read in now; null while the switch is off. */
  mode(): JobberVisitChangeMode | null {
    const { scheduleEdits } = getJobberConfig();
    return scheduleEdits === 'test' ? JobberVisitChangeMode.TEST : scheduleEdits === 'live' ? JobberVisitChangeMode.LIVE : null;
  }

  /**
   * Refused here as well as in the console, so a stale page or a direct call
   * cannot make a change the office has not switched on -- and a live change is
   * not queued behind a switch that would hold it for ever.
   */
  private requireMode(): JobberVisitChangeMode {
    const mode = this.mode();
    if (!mode)
      throw new ApplicationError(
        409,
        'JOBBER_SCHEDULE_EDITS_OFF',
        'Changing a visit from the Schedule is not switched on yet. Make the change in Jobber instead.',
      );
    const config = getJobberConfig();
    if (mode === JobberVisitChangeMode.LIVE && !(config.syncEnabled && config.pushEditsEnabled))
      throw new ApplicationError(
        409,
        'JOBBER_PUSHES_OFF',
        'Sending changes to Jobber is switched off. Make the change in Jobber instead.',
      );
    return mode;
  }

  /**
   * The visit as the sync stored it, of this organization only, with the
   * inspection it *is*. Only an imported visit is one: a work order that follows
   * a visit (2026-12-04) holds it without being it, and the office deletes that
   * visit from here as before -- the work order stays, on its last day.
   */
  private async storedVisit(organizationId: string, jobberVisitId: string) {
    const row = await this.prisma.jobberVisitImport.findFirst({
      where: { organizationId, jobberVisitId },
      select: { inspectionId: true, status: true, payload: true },
    });
    const parsed = row?.payload ? jobberVisitSchema.safeParse(row.payload) : null;
    if (!row || !parsed?.success)
      throw new ApplicationError(404, 'JOBBER_VISIT_NOT_FOUND', 'The sync has not read this Jobber visit.');
    return {
      inspectionId: row.status === JobberVisitImportStatus.IMPORTED ? row.inspectionId : null,
      payload: parsed.data as JobberVisit,
    };
  }
}

/**
 * Everyone Jobber has had on a visit the sync read in the last 90 days, from
 * the visits already stored. No call to Jobber. One list for the Schedule's
 * team picker and for the worker's guard, so they cannot disagree about who a
 * Jobber id is.
 */
export async function readJobberPeople(
  prisma: Pick<PrismaService, '$queryRaw'>,
  organizationId: string,
): Promise<JobberPerson[]> {
  const since = new Date(Date.now() - PERSON_SEEN_DAYS * 24 * 60 * 60_000);
  const rows = await prisma.$queryRaw<Array<{ id: string; name: string | null; email: string | null }>>`
    SELECT DISTINCT ON (node->>'id')
           node->>'id' AS id,
           node->'name'->>'full' AS name,
           lower(node->'email'->>'raw') AS email
      FROM "JobberVisitImport" AS visit,
           jsonb_array_elements(
             CASE WHEN jsonb_typeof(visit.payload->'assignedUsers'->'nodes') = 'array'
                  THEN visit.payload->'assignedUsers'->'nodes'
                  ELSE '[]'::jsonb END
           ) AS node
     WHERE visit."organizationId" = ${organizationId}::uuid
       AND visit."lastAttemptAt" >= ${since}
       AND node->>'id' IS NOT NULL
     ORDER BY node->>'id', visit."lastAttemptAt" DESC
  `;
  return rows
    .map((row) => ({
      jobberUserId: row.id,
      name: row.name?.trim() || row.email?.trim() || 'Somebody in Jobber',
      email: row.email?.trim() || null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
}

export const isVisitChangeKind = (value: string): value is JobberVisitChangeKind =>
  (JOBBER_VISIT_CHANGE_KINDS as readonly string[]).includes(value);
