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
 *
 * A work order the maintenance app has closed reads by that -- "Closed" -- and
 * not by the service status it was left at (the office, 2026-12-18, with work
 * order 44907, closed there and still "New" here: "it is not updated, this one
 * it says new but in maintenance says close"). The maintenance app keeps two
 * statuses, the work order's and its service schedule's, and closing the first
 * leaves the second where it was.
 */

/** The work order statuses that mean the maintenance app is done with it, in lower case. */
export const CLOSED_WORK_ORDER_STATUSES = ['closed', 'canceled by tenant', 'cancelled', 'canceled'];

export function isClosed(status: string | null | undefined): boolean {
  return CLOSED_WORK_ORDER_STATUSES.includes((status ?? '').trim().toLowerCase());
}

/** What the Maintenance status column reads for one hand-off: closed as the maintenance app wrote it, else its service status. */
export function maintenanceStatusOf(
  order: { status?: unknown; service_status?: unknown } | null | undefined,
): string | null {
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  const status = text(order?.status);
  return isClosed(status) ? status : text(order?.service_status);
}

/** More than the list has ever held; the answer goes into one `IN (...)`. */
const MOST = 5000;
/** The maintenance app has a few dozen statuses; a list longer than this is not one to choose from. */
const MOST_STATUSES = 100;

/** Each work order's last hand-off, and the status it carries. */
const lastHandoffs = (organizationId: string) => Prisma.sql`
  SELECT DISTINCT ON (w."inspectionId")
         w."inspectionId" AS "id",
         CASE
           WHEN LOWER(BTRIM(w."payload"->'work_order'->>'status')) = ANY(${CLOSED_WORK_ORDER_STATUSES}::text[])
             THEN BTRIM(w."payload"->'work_order'->>'status')
           ELSE NULLIF(BTRIM(w."payload"->'work_order'->>'service_status'), '')
         END AS "status"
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
