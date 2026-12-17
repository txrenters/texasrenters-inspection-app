import { onFileTenants, type InspectionOnFile } from '@texasrenters/shared';

import { ApplicationError } from '../common/errors';
import type { PrismaService } from '../common/prisma.service';
import { workOrderView } from '../work-orders/work-order-view';
import { visitAccess } from './property-details-view';
import { tenancyOnFile } from './tenancy-on-file';

/**
 * Who to call and how to get in at a job's property, for the job's page in
 * the console (the office, 2026-12-17: "can we auto fetch tenants contact
 * information? gate ... doesnt matter if inspection or workorder").
 *
 * The same file the phone's job screen reads (`TechnicianService.jobFile`):
 * the tenancy the Propertyware tenant report holds for the property, and the
 * building's gate code, lockbox code and key information. A work order's own
 * tenant, as the maintenance app sent it, comes first.
 *
 * Every row is this app's own stored copy and is read by the caller's
 * organization. Nothing here asks Propertyware, Jobber or the maintenance
 * app, so opening a job's page costs three reads of this database and no
 * provider call.
 *
 * The codes go to whoever may read the job (the office, 2026-12-17, asked
 * who sees them: "the user and technician") -- a technician has had them on
 * the phone since 2026-11-04. The property page still keeps its own behind
 * `properties:manage`, where the alarm, garage and mailbox codes and the
 * owner's numbers are too; none of those are here.
 *
 * The tenancy is matched as `tenancyOnFile` matches it, which refuses to
 * guess: a building of several units with no unit on the job answers with no
 * tenant, and a vacant one has none.
 */
export async function inspectionOnFile(
  prisma: PrismaService,
  organizationId: string,
  inspectionId: string,
): Promise<InspectionOnFile> {
  const inspection = await prisma.inspection.findFirst({
    where: { id: inspectionId, organizationId },
    select: { propertywareBuildingId: true, propertywareUnitId: true, propertywareLeaseId: true },
  });
  if (!inspection) throw new ApplicationError(404, 'INSPECTION_NOT_FOUND', 'Inspection was not found.');
  const buildingId = inspection.propertywareBuildingId;
  const [handoff, file, building] = await Promise.all([
    prisma.workOrderImport.findFirst({
      where: { organizationId, inspectionId },
      orderBy: { lastReceivedAt: 'desc' },
      select: { payload: true, lastReceivedAt: true },
    }),
    buildingId
      ? tenancyOnFile(prisma, {
          organizationId,
          buildingId,
          unitId: inspection.propertywareUnitId,
          leaseId: inspection.propertywareLeaseId,
        })
      : null,
    buildingId
      ? prisma.propertywareBuilding.findFirst({ where: { id: buildingId, organizationId }, select: { details: true } })
      : null,
  ]);
  const workOrder = handoff ? workOrderView(handoff.payload, handoff.lastReceivedAt) : null;
  // The report's primary contact; where the report has no line for the lease, the names on the lease alone.
  const names = file?.tenantNames.join(', ') || null;
  const contact = file?.tenancy
    ? {
        name: file.tenancy.contactName ?? names,
        phones: file.tenancy.contactPhones,
        email: file.tenancy.contactEmail,
      }
    : names
      ? { name: names, phones: [], email: null }
      : null;
  return {
    tenants: onFileTenants(workOrder?.tenants ?? [], contact),
    access: visitAccess(building?.details),
  };
}
