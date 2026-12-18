import { Prisma } from '@prisma/client';

import type { PrismaService } from '../common/prisma.service';

/**
 * The Work orders list by its Maintenance status column (the office,
 * 2026-12-18: "add a filter in table like ... maintenance status filter").
 *
 * The column is the maintenance app's own words for where the work is, kept
 * in each work order's last hand-off and nowhere else, so the filter reads
 * them there: one query of this app's own tables, only when the filter or its
 * list of choices is asked for. Nothing asks the maintenance app or Jobber.
 *
 * Matched without regard to case or the spaces around it: the maintenance app
 * writes "Scheduled" and "SCHEDULED" for the same thing.
 */

/** More than the list has ever held; the answer goes into one `IN (...)`. */
const MOST = 5000;
/** The maintenance app has a few dozen statuses; a list longer than this is not one to choose from. */
const MOST_STATUSES = 100;

/** Each work order's last hand-off, and the status it carries. */
const lastHandoffs = (organizationId: string) => Prisma.sql`
  SELECT DISTINCT ON (w."inspectionId")
         w."inspectionId" AS "id",
         NULLIF(BTRIM(w."payload"->'work_order'->>'service_status'), '') AS "status"
    FROM "WorkOrderImport" w
    JOIN "Inspection" i ON i."id" = w."inspectionId" AND i."organizationId" = w."organizationId"
   WHERE w."organizationId" = ${organizationId}::uuid
     AND w."status" = 'PROCESSED'
     AND i."source" = 'WORK_ORDER'
   ORDER BY w."inspectionId", w."lastReceivedAt" DESC
`;

/** The work orders the maintenance app has at this status now. */
export async function workOrdersAtMaintenanceStatus(
  prisma: Pick<PrismaService, '$queryRaw'>,
  organizationId: string,
  status: string,
): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT h."id"
      FROM (${lastHandoffs(organizationId)}) h
     WHERE LOWER(h."status") = LOWER(BTRIM(${status}))
     LIMIT ${MOST}
  `);
  return rows.map((row) => row.id);
}

export interface MaintenanceStatusCount {
  status: string;
  count: number;
}

/** The statuses the list holds now, the most common first, each as the maintenance app last wrote it. */
export async function maintenanceStatusCounts(
  prisma: Pick<PrismaService, '$queryRaw'>,
  organizationId: string,
): Promise<MaintenanceStatusCount[]> {
  const rows = await prisma.$queryRaw<Array<{ status: string; count: number }>>(Prisma.sql`
    SELECT MAX(h."status") AS "status", COUNT(*)::int AS "count"
      FROM (${lastHandoffs(organizationId)}) h
     WHERE h."status" IS NOT NULL
     GROUP BY LOWER(h."status")
     ORDER BY COUNT(*) DESC, LOWER(h."status") ASC
     LIMIT ${MOST_STATUSES}
  `);
  return rows.map((row) => ({ status: row.status, count: Number(row.count) }));
}
