import { MOST_OTHER_MATERIALS, UserRole, otherMaterialLine } from '@texasrenters/shared';

import type { AuthenticatedUser } from '../src/common/auth';
import { OtherMaterialsService } from '../src/technician/other-materials.service';

/**
 * What a technician used on a job that was not on the truck (the office,
 * 2026-12-29: "if the item is not ont truck at least they can record it").
 * People and items invented; the database is a stub.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const ADA = '20000000-0000-4000-8000-00000000000a';
const BEN = '20000000-0000-4000-8000-00000000000b';
const VISIT = '30000000-0000-4000-8000-000000000001';
const ITEM = '40000000-0000-4000-8000-000000000001';

const person = (id: string, name: string): AuthenticatedUser => ({
  id,
  authUserId: `auth-${id}`,
  organizationId: ORG,
  displayName: name,
  roles: [UserRole.INSPECTION_TECHNICIAN],
  permissions: [],
  mustChangePassword: false,
  principalType: 'USER',
});
const ada = person(ADA, 'Ada Lane');
const ben = person(BEN, 'Ben Sample');

type Row = Record<string, unknown>;

function harness(options: { assigned?: boolean; rows?: Row[] } = {}) {
  const rows: Row[] = [...(options.rows ?? [])];
  const audits: Row[] = [];
  let tick = 0;
  const db: Record<string, any> = {
    inspection: { findFirst: jest.fn(async () => (options.assigned === false ? null : { id: VISIT })) },
    jobOtherMaterial: {
      findFirst: jest.fn(async ({ where }: { where: Row }) => rows.find((row) => row.id === where.id && row.inspectionId === where.inspectionId) ?? null),
      findMany: jest.fn(async () => rows),
      count: jest.fn(async () => rows.length),
      create: jest.fn(async ({ data }: { data: Row }) => void rows.push({ ...data, createdAt: new Date(Date.UTC(2026, 11, 29, 15, tick++)) })),
      deleteMany: jest.fn(async ({ where }: { where: Row }) => void rows.splice(rows.findIndex((row) => row.id === where.id), 1)),
    },
    userProfile: { findMany: jest.fn(async () => [{ id: ADA, displayName: 'Ada Lane' }, { id: BEN, displayName: 'Ben Sample' }]) },
    auditLog: { create: jest.fn(async ({ data }: { data: Row }) => void audits.push(data)) },
    $queryRaw: jest.fn(async () => [{ found: 1 }]),
  };
  db.$transaction = jest.fn(async (work: (tx: unknown) => unknown) => work(db));
  return { service: new OtherMaterialsService(db as never), db, rows, audits };
}

const kept = (id: string, technicianId = ADA): Row => ({ id, inspectionId: VISIT, organizationId: ORG, technicianId, name: 'Door hinge', quantity: 2, note: '', createdAt: new Date('2026-12-29T15:00:00Z') });

describe('an item used that was not on the truck', () => {
  it('is kept on the job as typed, with how many, who and when, and is audited', async () => {
    const { service, db, audits } = harness();
    const { items } = await service.add(ada, VISIT, ITEM, { name: '  Door hinge ', quantity: 2, note: ' brass ' });
    expect(items).toEqual([{ id: ITEM, name: 'Door hinge', quantity: 2, note: 'brass', addedAt: '2026-12-29T15:00:00.000Z', by: 'Ada Lane' }]);
    expect(db.jobOtherMaterial.create.mock.calls[0][0].data).toMatchObject({ id: ITEM, organizationId: ORG, inspectionId: VISIT, technicianId: ADA });
    expect(audits[0]).toMatchObject({ action: 'JOB_OTHER_MATERIAL_ADDED', entityId: VISIT, metadata: { materialId: ITEM, name: 'Door hinge', quantity: 2 } });
    expect(otherMaterialLine(items[0]!)).toBe('2 × Door hinge');
  });

  it('is kept once however often the phone sends it', async () => {
    const { service, db } = harness();
    await service.add(ada, VISIT, ITEM, { name: 'Door hinge', quantity: 2 });
    const again = await service.add(ada, VISIT, ITEM, { name: 'Door hinge', quantity: 2 });
    expect(again.items).toHaveLength(1);
    expect(db.jobOtherMaterial.create).toHaveBeenCalledTimes(1);
  });

  it('is refused with no name, no amount, or more decimals than two, and nothing is written', async () => {
    const { service, db } = harness();
    for (const body of [{ name: ' ', quantity: 1 }, { name: 'Caulk', quantity: 0 }, { name: 'Caulk', quantity: 1.234 }, { name: 'Caulk' }])
      await expect(service.add(ada, VISIT, ITEM, body)).rejects.toMatchObject({ code: 'OTHER_MATERIAL_INVALID' });
    expect(db.jobOtherMaterial.create).not.toHaveBeenCalled();
    await service.add(ada, VISIT, ITEM, { name: 'Caulk', quantity: 0.5 });
    expect(db.jobOtherMaterial.create).toHaveBeenCalledTimes(1);
  });

  it('is only for a visit the technician is on now: any other is not found, to read or to write', async () => {
    const { service, db } = harness({ assigned: false });
    await expect(service.mine(ada, VISIT)).rejects.toMatchObject({ code: 'ASSIGNED_INSPECTION_NOT_FOUND' });
    await expect(service.add(ada, VISIT, ITEM, { name: 'Caulk', quantity: 1 })).rejects.toMatchObject({ code: 'ASSIGNED_INSPECTION_NOT_FOUND' });
    await expect(service.remove(ada, VISIT, ITEM)).rejects.toMatchObject({ code: 'ASSIGNED_INSPECTION_NOT_FOUND' });
    expect(db.jobOtherMaterial.create).not.toHaveBeenCalled();
    expect(db.inspection.findFirst.mock.calls[0][0].where).toMatchObject({ id: VISIT, organizationId: ORG, assignments: { some: { technicianId: ADA, isCurrent: true } } });
  });

  it('stops at the most a job holds, with a realistic full job', async () => {
    const full = Array.from({ length: MOST_OTHER_MATERIALS }, (_, index) => kept(`50000000-0000-4000-8000-${String(index).padStart(12, '0')}`));
    const { service, db } = harness({ rows: full });
    await expect(service.add(ada, VISIT, ITEM, { name: 'Caulk', quantity: 1 })).rejects.toMatchObject({ code: 'OTHER_MATERIALS_FULL' });
    expect(db.jobOtherMaterial.create).not.toHaveBeenCalled();
  });

  it('is taken off by whoever added it, audited; not by somebody else; and one already gone changes nothing', async () => {
    const { service, audits, rows } = harness({ rows: [kept(ITEM, ADA)] });
    await expect(service.remove(ben, VISIT, ITEM)).rejects.toMatchObject({ code: 'OTHER_MATERIAL_NOT_YOURS' });
    expect(rows).toHaveLength(1);
    expect((await service.remove(ada, VISIT, ITEM)).items).toEqual([]);
    expect(audits[0]).toMatchObject({ action: 'JOB_OTHER_MATERIAL_REMOVED', metadata: { materialId: ITEM, name: 'Door hinge', quantity: 2 } });
    expect((await service.remove(ada, VISIT, ITEM)).items).toEqual([]);
    expect(audits).toHaveLength(1);
  });

  it('is read by the office for a visit of its organization only, and the office writes nothing', async () => {
    const { service, db } = harness({ rows: [kept(ITEM)] });
    expect((await service.forOffice({ organizationId: ORG }, VISIT)).items).toHaveLength(1);
    expect(db.inspection.findFirst.mock.calls[0][0].where).toEqual({ id: VISIT, organizationId: ORG });
    const none = harness({ assigned: false });
    await expect(none.service.forOffice({ organizationId: ORG }, VISIT)).rejects.toMatchObject({ code: 'INSPECTION_NOT_FOUND' });
  });
});
