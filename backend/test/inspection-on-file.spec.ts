import { inspectionOnFile } from '../src/admin/inspection-on-file';
import type { PrismaService } from '../src/common/prisma.service';
import { workOrderView } from '../src/work-orders/work-order-view';

/**
 * The tenant and the way in that a job's page shows below its instructions
 * (the office, 2026-12-17: "can we auto fetch tenants contact information?
 * gate ... doesnt matter if inspection or workorder"). Read from this app's
 * own copies, within the caller's organization. Every name, number and code
 * is invented.
 */

jest.mock('../src/work-orders/work-order-view', () => ({ workOrderView: jest.fn() }));
const readWorkOrder = workOrderView as jest.MockedFunction<typeof workOrderView>;

const ORG = '00000000-0000-4000-8000-000000000002';

const LEASE = {
  leaseName: 'Tenant, Sample',
  tenantDisplayNames: ['Sample Tenant', 'Second Tenant'],
  moveInDate: null,
  endDate: null,
  scheduledMoveOutDate: null,
};
const TENANCY = {
  leaseName: 'Tenant, Sample',
  contactName: 'Sample Tenant',
  contactPhones: ['(555) 010-0142'],
  contactEmail: 'tenant@example.test',
};
/** The building's custom fields as the sync stores them. */
const DETAILS = {
  building: {},
  leasing: {},
  management: {},
  customFields: [
    { name: 'Key Information - anything we need to know', value: '#4 in the key box' },
    { name: 'Lockbox Code', value: 'Supra 0000' },
    { name: 'Gated Community? Gate Code?', value: '4321' },
    { name: 'Alarm System Code', value: '1111' },
  ],
};

function build({
  inspection = { propertywareBuildingId: 'building-1', propertywareUnitId: 'unit-1', propertywareLeaseId: 'lease-1' } as {
    propertywareBuildingId: string | null;
    propertywareUnitId: string | null;
    propertywareLeaseId: string | null;
  } | null,
  leases = [LEASE],
  tenancies = [TENANCY],
  units = 1,
  handoff = null as { payload: unknown; lastReceivedAt: Date } | null,
} = {}) {
  const prisma = {
    inspection: { findFirst: jest.fn().mockResolvedValue(inspection) },
    workOrderImport: { findFirst: jest.fn().mockResolvedValue(handoff) },
    propertywareLease: { findMany: jest.fn().mockResolvedValue(leases) },
    propertywareTenant: { findMany: jest.fn().mockResolvedValue(tenancies) },
    propertywareUnit: { count: jest.fn().mockResolvedValue(units) },
    propertywareBuilding: { findFirst: jest.fn().mockResolvedValue({ details: DETAILS }) },
  };
  return { prisma, read: () => inspectionOnFile(prisma as unknown as PrismaService, ORG, 'job-1') };
}

beforeEach(() => readWorkOrder.mockReset());

describe('what is on file for a job', () => {
  it('is the lease’s contact and the building’s gate, lockbox and key lines, for an inspection', async () => {
    const { prisma, read } = build();
    await expect(read()).resolves.toEqual({
      tenants: [{ name: 'Sample Tenant', phones: ['(555) 010-0142'], email: 'tenant@example.test', source: 'PROPERTYWARE' }],
      // The alarm code stays on the property page.
      access: [
        { label: 'Key Information', value: '#4 in the key box' },
        { label: 'Lockbox Code', value: 'Supra 0000' },
        { label: 'Gate Code', value: '4321' },
      ],
    });
    // Every read is the caller's organization's, and the job is found there first.
    expect(prisma.inspection.findFirst.mock.calls[0][0].where).toEqual({ id: 'job-1', organizationId: ORG });
    expect(prisma.workOrderImport.findFirst.mock.calls[0][0].where).toEqual({ organizationId: ORG, inspectionId: 'job-1' });
    expect(prisma.propertywareBuilding.findFirst.mock.calls[0][0].where).toEqual({ id: 'building-1', organizationId: ORG });
    expect(prisma.propertywareTenant.findMany.mock.calls[0][0].where).toMatchObject({ organizationId: ORG });
  });

  it('puts a work order’s own tenant first, and adds what Propertyware has that it does not', async () => {
    readWorkOrder.mockReturnValue({
      tenants: [{ name: 'Sample Tenant', phone: '5550100199', email: null }],
    } as unknown as ReturnType<typeof workOrderView>);
    const { read } = build({ handoff: { payload: {}, lastReceivedAt: new Date('2026-12-17T00:00:00Z') } });
    const onFile = await read();
    expect(onFile.tenants).toEqual([
      { name: 'Sample Tenant', phones: ['5550100199', '(555) 010-0142'], email: 'tenant@example.test', source: 'WORK_ORDER' },
    ]);
  });

  it('names nobody where the tenancy is not certain, and still gives the way in', async () => {
    // Two tenancies in a building of two units, and no lease on the job: whose is it?
    const { read } = build({
      inspection: { propertywareBuildingId: 'building-1', propertywareUnitId: null, propertywareLeaseId: null },
      tenancies: [TENANCY, { ...TENANCY, leaseName: 'Other, Person', contactName: 'Other Person' }],
      units: 2,
    });
    const onFile = await read();
    expect(onFile.tenants).toEqual([]);
    expect(onFile.access).toHaveLength(3);
  });

  it('gives the names on the lease where the tenant report has no line for it', async () => {
    const { read } = build({ tenancies: [] });
    expect((await read()).tenants).toEqual([
      { name: 'Sample Tenant, Second Tenant', phones: [], email: null, source: 'PROPERTYWARE' },
    ]);
  });

  it('is empty for a job with no property, and reads no property for it', async () => {
    const { prisma, read } = build({
      inspection: { propertywareBuildingId: null, propertywareUnitId: null, propertywareLeaseId: null },
    });
    await expect(read()).resolves.toEqual({ tenants: [], access: [] });
    expect(prisma.propertywareBuilding.findFirst).not.toHaveBeenCalled();
    expect(prisma.propertywareTenant.findMany).not.toHaveBeenCalled();
  });

  it('refuses a job that is not the caller’s organization’s, before reading anything else', async () => {
    const { prisma, read } = build({ inspection: null });
    await expect(read()).rejects.toMatchObject({ code: 'INSPECTION_NOT_FOUND' });
    expect(prisma.workOrderImport.findFirst).not.toHaveBeenCalled();
    expect(prisma.propertywareBuilding.findFirst).not.toHaveBeenCalled();
  });
});
