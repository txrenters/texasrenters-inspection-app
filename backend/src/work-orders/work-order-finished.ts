import { Prisma, WorkOrderDoneOutcome } from '@prisma/client';
import type { WorkOrderReportedDone } from '@texasrenters/shared';

import { UPCOMING_INSPECTION_STATUSES } from '../common/inspection-done';
import type { PrismaService } from '../common/prisma.service';

/**
 * Work orders the maintenance app has as finished whose Jobber job nobody has
 * completed (the office, 2026-12-08, with three of them: "work orders that is
 * finish to maintenance db but stay unscheduled in jobber ... some user do not
 * update the status in jobber").
 *
 * **Finished in maintenance**: the last hand-off's `service_status` starts
 * with "Completed" or "Service completed" ("COMPLETED - VERIFIED - WAITING ON
 * BILL", "SERVICE COMPLETED - CALL TENANT FOR FOLLOWUP"), or it carries a
 * `completed_date`. The maintenance app sends a work order again whenever it
 * changes, so the last hand-off is its status now. Or its notes or messages
 * say the work was done (`reportedDone`, 2026-12-10: work order 44871's
 * vendor wrote "Job is complete." while its status still said "Scheduled").
 *
 * **Not done in Jobber**: no visit the sync stored for its Jobber job is
 * completed -- the job is unscheduled, or scheduled and still open -- or it has
 * no Jobber job at all.
 *
 * Reads this app's own tables. Nothing asks Jobber or the maintenance app.
 */

/** `service_status` values that mean the work is finished, as a Postgres regex (case-insensitive). */
export const FINISHED_SERVICE_STATUS = '^\\s*(service\\s+)?completed';

/** The same rule in JavaScript, for one status already in hand. */
export const isFinishedServiceStatus = (status: string | null | undefined) =>
  typeof status === 'string' && new RegExp(FINISHED_SERVICE_STATUS, 'i').test(status);

/**
 * **Reported done**: its notes or messages say the work was done, as the AI
 * read them (`WorkOrderDoneReaderService`, 2026-12-10), and nobody has said
 * "Not done" since. For the visit `i`.
 */
const reportedDone = Prisma.sql`EXISTS (
           SELECT 1
             FROM "WorkOrderDoneReading" r
            WHERE r."organizationId" = i."organizationId"
              AND r."inspectionId" = i."id"
              AND r."outcome" = 'DONE'
              AND r."dismissedAt" IS NULL
         )`;

/**
 * The same, for one visit's stored reading: the sentence and its date while it
 * stands, null when there is none or somebody said "Not done".
 */
export function reportedDoneOf(
  reading: {
    outcome: WorkOrderDoneOutcome;
    quote: string | null;
    quoteSource: string | null;
    saidOn: Date | null;
    dismissedAt: Date | null;
  } | null | undefined,
): WorkOrderReportedDone | null {
  if (!reading || reading.outcome !== WorkOrderDoneOutcome.DONE || reading.dismissedAt || !reading.quote) return null;
  return {
    quote: reading.quote,
    source: reading.quoteSource === 'MESSAGES' ? 'MESSAGES' : reading.quoteSource === 'JOBBER' ? 'JOBBER' : 'NOTE',
    saidOn: reading.saidOn?.toISOString() ?? null,
  };
}

/** Enough for years of them; a list this long is itself the finding. */
const MOST = 5000;

export async function finishedNotDoneInJobber(
  prisma: Pick<PrismaService, '$queryRaw'>,
  organizationId: string,
): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT i."id"
      FROM "Inspection" i
      JOIN LATERAL (
        SELECT w."payload"
          FROM "WorkOrderImport" w
         WHERE w."organizationId" = i."organizationId"
           AND w."inspectionId" = i."id"
           AND w."status" = 'PROCESSED'
         ORDER BY w."lastReceivedAt" DESC
         LIMIT 1
      ) h ON TRUE
     WHERE i."organizationId" = ${organizationId}::uuid
       AND i."source" = 'WORK_ORDER'
       AND (
         (h."payload"->'work_order'->>'service_status') ~* ${FINISHED_SERVICE_STATUS}
         OR NULLIF(h."payload"->'work_order'->>'completed_date', '') IS NOT NULL
         OR ${reportedDone}
       )
       AND NOT EXISTS (
         SELECT 1
           FROM "JobberVisitImport" v
          WHERE v."organizationId" = i."organizationId"
            AND v."jobberJobId" = i."jobberJobId"
            AND NULLIF(v."payload"->>'completedAt', '') IS NOT NULL
       )
     ORDER BY i."scheduledAt" DESC
     LIMIT ${MOST}
  `);
  return rows.map((row) => row.id);
}

/**
 * The work orders "Unassigned" would list that are already done, so it can
 * leave them out (the office, 2026-12-09, with work order 44763 -- "COMPLETED -
 * VERIFIED - WAITING ON BILL" in the maintenance app and still waiting for a
 * technician here: "if we can detect if the job is complete somehow do not show
 * it there").
 *
 * A work order's visit here stays scheduled until the maintenance app closes
 * the work order, and "completed, waiting on bill" is not closed. Done is
 * any way of knowing: the maintenance app has it as finished (the rule
 * above), a visit the sync stored for its Jobber job is completed, or its
 * notes or messages say so and nobody has said "Not done".
 *
 * Only among the visits that list shows -- still to come, nobody on them -- so
 * the answer is as short as that list. They stay on the Work orders list, under
 * "Finished, not done in Jobber" where Jobber still has them open.
 *
 * Reads this app's own tables. Nothing asks Jobber or the maintenance app, and
 * nothing is changed: the visit's own status is as it was.
 */
export async function unassignedWorkOrdersAlreadyDone(
  prisma: Pick<PrismaService, '$queryRaw'>,
  organizationId: string,
): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT i."id"
      FROM "Inspection" i
     WHERE i."organizationId" = ${organizationId}::uuid
       AND i."source" = 'WORK_ORDER'
       AND i."status"::text = ANY(${UPCOMING_INSPECTION_STATUSES as string[]}::text[])
       AND NOT EXISTS (
         SELECT 1
           FROM "InspectionAssignment" a
          WHERE a."inspectionId" = i."id"
            AND a."isCurrent"
       )
       AND (
         EXISTS (
           SELECT 1
             FROM (
               SELECT w."payload"
                 FROM "WorkOrderImport" w
                WHERE w."organizationId" = i."organizationId"
                  AND w."inspectionId" = i."id"
                  AND w."status" = 'PROCESSED'
                ORDER BY w."lastReceivedAt" DESC
                LIMIT 1
             ) h
            WHERE (h."payload"->'work_order'->>'service_status') ~* ${FINISHED_SERVICE_STATUS}
               OR NULLIF(h."payload"->'work_order'->>'completed_date', '') IS NOT NULL
         )
         OR EXISTS (
           SELECT 1
             FROM "JobberVisitImport" v
            WHERE v."organizationId" = i."organizationId"
              AND v."jobberJobId" = i."jobberJobId"
              AND NULLIF(v."payload"->>'completedAt', '') IS NOT NULL
         )
         OR ${reportedDone}
       )
     LIMIT ${MOST}
  `);
  return rows.map((row) => row.id);
}
