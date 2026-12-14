import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { UserRole } from '@texasrenters/shared';

import { InspectionReportDetailsDto } from '../src/admin/admin.dto';
import { AdminService } from '../src/admin/admin.service';
import type { AuthenticatedUser } from '../src/common/auth';
import { PresenceService } from '../src/realtime/presence.service';

/**
 * The office corrects the title and date a report prints (the office,
 * 2026-12-15: "we should also be able to change the date, change the job
 * title"). The report's only: nothing else on the visit is written. Ids and
 * names invented.
 */

const ORG = '41000000-0000-4000-8000-000000000001';
const JOB = '41000000-0000-4000-8000-000000000002';

const office: AuthenticatedUser = {
  id: '41000000-0000-4000-8000-000000000003',
  authUserId: 'auth-office',
  organizationId: ORG,
  displayName: 'Ada Lane',
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: ['inspections:manage'],
  mustChangePassword: false,
  principalType: 'USER',
};

function harness(found: { reportTitle: string | null; reportDate: Date | null } | null = { reportTitle: null, reportDate: null }) {
  const tx = {
    inspection: { update: jest.fn().mockResolvedValue({}) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    inspection: { findFirst: jest.fn().mockResolvedValue(found ? { id: JOB, ...found } : null) },
    $transaction: jest.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
  };
  const service = new AdminService(prisma as never, new PresenceService());
  const audits = () => tx.auditLog.create.mock.calls.map(([call]) => call.data);
  return { tx, prisma, service, audits };
}

describe("the report's title and date", () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-15T18:00:00.000Z'), doNotFake: ['setImmediate', 'nextTick'] }));
  afterEach(() => jest.useRealTimers());

  it('writes only the two report fields, inside this organization, and says who, why, before and after', async () => {
    const { tx, prisma, service, audits } = harness();

    const answer = await service.updateReportDetails(office, JOB, {
      reportTitle: '  Move-out   re-walk  ',
      reportDate: '2026-12-12',
      reason: ' Walked on the 12th. ',
    });

    expect(answer).toEqual({ reportTitle: 'Move-out re-walk', reportDate: '2026-12-12' });
    expect(prisma.inspection.findFirst.mock.calls[0]![0].where).toEqual({ id: JOB, organizationId: ORG });
    // Nothing but the report's own fields: the visit's day, its Jobber title and status are not touched.
    expect(tx.inspection.update).toHaveBeenCalledWith({
      where: { id: JOB },
      data: { reportTitle: 'Move-out re-walk', reportDate: new Date('2026-12-12T00:00:00.000Z') },
    });
    expect(audits()).toEqual([
      expect.objectContaining({
        action: 'INSPECTION_REPORT_DETAILS_CHANGED',
        actorUserId: office.id,
        entityId: JOB,
        metadata: {
          reason: 'Walked on the 12th.',
          before: { reportTitle: null, reportDate: null },
          after: { reportTitle: 'Move-out re-walk', reportDate: '2026-12-12' },
        },
      }),
    ]);
  });

  it('leaves a field that was not sent as it is, and puts back the default for an empty one', async () => {
    const { tx, service } = harness({ reportTitle: 'Old title', reportDate: new Date('2026-12-01T00:00:00.000Z') });

    const answer = await service.updateReportDetails(office, JOB, { reportTitle: '', reason: 'Back to the form name' });

    expect(answer).toEqual({ reportTitle: null, reportDate: '2026-12-01' });
    expect(tx.inspection.update.mock.calls[0]![0].data).toEqual({
      reportTitle: null,
      reportDate: new Date('2026-12-01T00:00:00.000Z'),
    });
  });

  it('writes nothing and records nothing when nothing changed', async () => {
    const { tx, service, audits } = harness({ reportTitle: 'Same', reportDate: null });

    await service.updateReportDetails(office, JOB, { reportTitle: 'Same', reportDate: null, reason: 'Again' });

    expect(tx.inspection.update).not.toHaveBeenCalled();
    expect(audits()).toEqual([]);
  });

  it('refuses a day after today in Texas, and one not on the calendar', async () => {
    const { tx, service } = harness();

    await expect(
      service.updateReportDetails(office, JOB, { reportDate: '2026-12-16', reason: 'Tomorrow' }),
    ).rejects.toMatchObject({ code: 'REPORT_DATE_IN_FUTURE' });
    await expect(
      service.updateReportDetails(office, JOB, { reportDate: '2026-02-31', reason: 'No such day' }),
    ).rejects.toMatchObject({ code: 'REPORT_DATE_INVALID' });
    expect(tx.inspection.update).not.toHaveBeenCalled();
  });

  it("refuses another organization's inspection as not found", async () => {
    const { service } = harness(null);

    await expect(
      service.updateReportDetails(office, JOB, { reportTitle: 'X', reason: 'Because' }),
    ).rejects.toMatchObject({ code: 'INSPECTION_NOT_FOUND' });
  });

  it('asks for a reason and a plain day', async () => {
    const problems = async (body: object) =>
      (await validate(plainToInstance(InspectionReportDetailsDto, body), { whitelist: true, forbidNonWhitelisted: true })).map(
        (error) => error.property,
      );

    expect(await problems({ reportTitle: 'Fine', reason: 'ok' })).toEqual(['reason']);
    expect(await problems({ reportDate: '12/12/2026', reason: 'Because' })).toEqual(['reportDate']);
    expect(await problems({ reportDate: '', reason: 'Because' })).toEqual([]);
    expect(await problems({ reportDate: null, reportTitle: null, reason: 'Because' })).toEqual([]);
    expect(await problems({ reportTitle: 'x'.repeat(201), reason: 'Because' })).toEqual(['reportTitle']);
  });
});
