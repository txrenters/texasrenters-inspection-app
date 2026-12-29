import { zoneNumberOf, type ScheduleJobTitleParts } from '@texasrenters/shared';

import { ApplicationError } from '../common/errors';
import type { PrismaService } from '../common/prisma.service';

/**
 * What the Schedule's New Job window writes an inspection's title from (the
 * office, 2026-12-29): the street line and the zone of the address chosen.
 *
 * The zone is the tenant report's, as everywhere else: the one most of the
 * home's current tenancies are filed under. A vacant home has none current --
 * the usual case for a move-in -- so the tenancy that ended last answers
 * instead; a home is in the zone it was in. Null where no tenancy ever named
 * one: the title leaves the zone out.
 *
 * Two reads of this app's own tables. Nothing is asked of Jobber, a map
 * provider or an AI.
 */
export async function jobTitleParts(
  prisma: Pick<PrismaService, 'propertywareBuilding' | 'propertywareTenant'>,
  organizationId: string,
  buildingId: string,
): Promise<ScheduleJobTitleParts> {
  const building = await prisma.propertywareBuilding.findFirst({
    where: { id: buildingId, organizationId },
    select: { name: true, addressLine1: true },
  });
  if (!building) throw new ApplicationError(404, 'PROPERTY_NOT_FOUND', 'Property was not found.');
  const tenancies = await prisma.propertywareTenant.findMany({
    where: { organizationId, propertywareBuildingId: buildingId, zone: { not: null } },
    select: { zone: true, isActive: true },
    // The latest to end first; one with no end date is still running.
    orderBy: [{ endDate: { sort: 'desc', nulls: 'first' } }, { startDate: { sort: 'desc', nulls: 'last' } }],
    take: 50,
  });
  const zones = (rows: typeof tenancies) => rows.map((row) => zoneNumberOf(row.zone)).filter((zone): zone is string => zone !== null);
  const current = zones(tenancies.filter((row) => row.isActive));
  return {
    address: building.addressLine1?.trim() || building.name,
    zone: mostCommon(current) ?? zones(tenancies.filter((row) => !row.isActive))[0] ?? null,
  };
}

/** The value most of them have, the first of a tie; null for none. */
function mostCommon(values: readonly string[]): string | null {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
