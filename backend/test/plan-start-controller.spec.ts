import { ValidationPipe } from '@nestjs/common';

import type { AuthenticatedRequest } from '../src/common/auth';
import type { PrismaService } from '../src/common/prisma.service';
import { PlanBuildGuard } from '../src/planning/plan-build-guard';
import { PlanStartController } from '../src/planning/plan-start.controller';
import type { PlanStartService } from '../src/planning/plan-start.service';
import { PlanStartDto, PlanStartPreviewQueryDto } from '../src/planning/planning.dto';

/** The pipe `main.ts` sets up: what it lets through is what the service is handed. */
const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
const asQuery = (query: Record<string, string>) =>
  pipe.transform(query, { type: 'query', metatype: PlanStartPreviewQueryDto });
const asBody = (body: Record<string, unknown>) =>
  pipe.transform(body, { type: 'body', metatype: PlanStartDto });

const request = {
  user: { id: 'coordinator-1', organizationId: 'org-1' },
  setTimeout: jest.fn(),
} as unknown as AuthenticatedRequest;

function build(
  plan: { quarterYear: number; quarterNumber: number } | null = {
    quarterYear: 2027,
    quarterNumber: 1,
  },
) {
  const findFirst = jest.fn().mockResolvedValue(plan);
  const starts = {
    preview: jest.fn().mockResolvedValue({}),
    move: jest.fn().mockResolvedValue({ moved: 45 }),
  };
  const builds = new PlanBuildGuard();
  const controller = new PlanStartController(
    { tbpQuarterPlan: { findFirst } } as unknown as PrismaService,
    builds,
    starts as unknown as PlanStartService,
  );
  return { controller, starts, builds, findFirst };
}

describe('what the console may ask', () => {
  /** `Boolean('false')` is true: a box left clear would otherwise ask for Mondays. */
  it('reads Mondays from a query string as the word says', async () => {
    await expect(asQuery({ startsOn: '2027-01-05', useMondays: 'false' })).resolves.toMatchObject({
      useMondays: false,
    });
    await expect(asQuery({ useMondays: 'true' })).resolves.toMatchObject({ useMondays: true });
    expect((await asQuery({})).useMondays).toBeUndefined();
  });

  it('refuses anything else', async () => {
    await expect(asQuery({ useMondays: 'yes' })).rejects.toThrow();
    await expect(asQuery({ startsOn: 'Jan 5' })).rejects.toThrow();
    await expect(asBody({})).rejects.toThrow();
    await expect(asBody({ startsOn: '2027-01-05', organizationId: 'org-2' })).rejects.toThrow();
  });
});

describe('moving the start', () => {
  it('moves the caller’s own plan, once', async () => {
    const { controller, starts, findFirst } = build();

    await expect(
      controller.move(request, 'plan-1', { startsOn: '2027-01-05', useMondays: true }),
    ).resolves.toEqual({ moved: 45 });

    expect(findFirst.mock.calls[0][0].where).toEqual({ id: 'plan-1', organizationId: 'org-1' });
    expect(starts.move).toHaveBeenCalledWith(request.user, 'plan-1', {
      startsOn: '2027-01-05',
      useMondays: true,
    });
  });

  it('waits for a build that is laying out the same days', async () => {
    const { controller, starts, builds } = build();
    let finish = () => {};
    const building = builds.run(
      'org-1',
      'Q1 2027',
      () => new Promise<void>((resolve) => (finish = resolve)),
    );

    await expect(
      controller.move(request, 'plan-1', { startsOn: '2027-01-05' }),
    ).rejects.toMatchObject({ code: 'PLAN_BUILD_RUNNING' });
    expect(starts.move).not.toHaveBeenCalled();
    finish();
    await building;
  });

  it('finds no plan of another organization', async () => {
    const { controller, starts } = build(null);

    await expect(
      controller.move(request, 'plan-1', { startsOn: '2027-01-05' }),
    ).rejects.toMatchObject({ code: 'PLAN_NOT_FOUND' });
    expect(starts.move).not.toHaveBeenCalled();
  });

  it('looks for the caller’s organization only', async () => {
    const { controller, starts } = build();

    await controller.preview(request, 'plan-1', { startsOn: '2027-01-05' });

    expect(starts.preview).toHaveBeenCalledWith('org-1', 'plan-1', {
      startsOn: '2027-01-05',
      useMondays: undefined,
    });
  });
});
