import { Inject, Injectable } from '@nestjs/common';
import { InspectionSource, JobberRecordKind, JobberVisitImportStatus, Prisma, UserRole, WorkOrderImportStatus } from '@prisma/client';
import type { JobberUnscheduled } from '@texasrenters/shared';

import { UPCOMING_INSPECTION_STATUSES } from '../../common/inspection-done';
import { PrismaService } from '../../common/prisma.service';
import { workOrderStanding } from '../../work-orders/work-order-standing';
import { unscheduledVisits, type StoredVisitCopy } from './jobber-unscheduled';

/** Most cards the panel is handed; a list longer than this is itself the finding, and says so. */
export const UNSCHEDULED_MOST = 300;

interface Loose {
  job?: { id?: string | null } | null;
  property?: { id?: string | null } | null;
}

/**
 * Loads Jobber's Unscheduled list for `unscheduledVisits`. Seven reads of this
 * app's own tables an open of the panel, and again every two minutes while a
 * Schedule is open (its count). Nothing here asks Jobber or any billed
 * provider, and nothing is changed.
 */
@Injectable()
export class JobberUnscheduledService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async list(organizationId: string, now = new Date()): Promise<JobberUnscheduled> {
    // Every visit either copy has with no start and not completed. The other copy may say otherwise, and is read next.
    const candidates = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT visit."jobberVisitId" AS id
        FROM "JobberVisitImport" AS visit
       WHERE visit."organizationId" = ${organizationId}::uuid
         AND visit.payload IS NOT NULL
         AND NULLIF(visit.payload->>'startAt', '') IS NULL
         AND NULLIF(visit.payload->>'completedAt', '') IS NULL
         AND visit."status"::text <> 'IGNORED'
      UNION
      SELECT record."jobberId" AS id
        FROM "JobberRecord" AS record
       WHERE record."organizationId" = ${organizationId}::uuid
         AND record."kind"::text = 'VISIT'
         AND record."deletedInJobberAt" IS NULL
         AND NULLIF(record.payload->>'startAt', '') IS NULL
         AND NULLIF(record.payload->>'completedAt', '') IS NULL
       LIMIT ${UNSCHEDULED_MOST + 1}
    `);
    const more = candidates.length > UNSCHEDULED_MOST;
    const ids = candidates.slice(0, UNSCHEDULED_MOST).map((row) => row.id);
    if (!ids.length) return { visits: [], more: false, readAt: now.toISOString() };

    const [imports, records, technicians] = await Promise.all([
      this.prisma.jobberVisitImport.findMany({
        where: { organizationId, jobberVisitId: { in: ids } },
        select: { jobberVisitId: true, payload: true, status: true, lastAttemptAt: true, updatedAt: true },
      }),
      this.prisma.jobberRecord.findMany({
        where: { organizationId, kind: JobberRecordKind.VISIT, jobberId: { in: ids } },
        select: { jobberId: true, payload: true, lastSeenAt: true, deletedInJobberAt: true },
      }),
      this.prisma.userProfile.findMany({
        where: { isActive: true, memberships: { some: { organizationId, role: UserRole.INSPECTION_TECHNICIAN } } },
        select: { id: true, displayName: true, email: true },
      }),
    ]);
    const copies: StoredVisitCopy[] = [
      ...imports
        .filter((row) => row.payload)
        .map((row) => ({
          jobberVisitId: row.jobberVisitId,
          payload: row.payload,
          seenAt: row.lastAttemptAt ?? row.updatedAt,
          gone: row.status === JobberVisitImportStatus.IGNORED,
        })),
      ...records.map((row) => ({
        jobberVisitId: row.jobberId,
        payload: row.payload,
        seenAt: row.lastSeenAt,
        gone: Boolean(row.deletedInJobberAt),
      })),
    ];

    const idsOf = (pick: (payload: Loose) => string | null | undefined) => [
      ...new Set(copies.map((copy) => pick((copy.payload ?? {}) as Loose)).filter((id): id is string => Boolean(id))),
    ];
    const jobIds = idsOf((payload) => payload.job?.id);
    const propertyIds = idsOf((payload) => payload.property?.id);

    const [jobs, links, workOrders] = await Promise.all([
      jobIds.length
        ? this.prisma.jobberRecord.findMany({
            where: { organizationId, kind: JobberRecordKind.JOB, jobberId: { in: jobIds } },
            select: { jobberId: true, status: true },
          })
        : [],
      propertyIds.length
        ? this.prisma.jobberPropertyLink.findMany({
            where: { organizationId, jobberPropertyId: { in: propertyIds }, propertywareBuildingId: { not: null } },
            select: { jobberPropertyId: true, propertywareBuildingId: true },
          })
        : [],
      jobIds.length
        ? this.prisma.inspection.findMany({
            where: { organizationId, source: InspectionSource.WORK_ORDER, jobberJobId: { in: jobIds } },
            select: {
              id: true,
              status: true,
              jobberJobId: true,
              workOrderImports: {
                where: { status: WorkOrderImportStatus.PROCESSED },
                orderBy: { lastReceivedAt: 'desc' },
                take: 1,
                select: { payload: true },
              },
            },
          })
        : [],
    ]);

    return {
      visits: unscheduledVisits({
        copies,
        technicians,
        buildingOfProperty: new Map(links.map((link) => [link.jobberPropertyId, link.propertywareBuildingId!] as const)),
        archivedJobs: new Set(jobs.filter((job) => job.status?.toLowerCase() === 'archived').map((job) => job.jobberId)),
        workOrders: new Map(
          workOrders.map((row) => [
            row.jobberJobId!,
            {
              inspectionId: row.id,
              // No longer to come here -- done or cancelled -- or finished in the maintenance app.
              done:
                !UPCOMING_INSPECTION_STATUSES.includes(row.status) ||
                Boolean(workOrderStanding(row.workOrderImports[0]?.payload).finished),
            },
          ]),
        ),
      }),
      more,
      readAt: now.toISOString(),
    };
  }
}
