import { ValidationPipe } from '@nestjs/common';

import { PlanQuarterDto, PlanRoutingSettingsDto } from '../src/planning/planning.dto';

/**
 * The dates chosen for a template's groups, as the console sends them with a
 * build (the office, 2026-12-24). Through the app's own pipe, which refuses a
 * field its DTO does not name.
 */
describe('group dates in a build request', () => {
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  const GROUP = '0dd00000-0000-4000-8000-000000000001';
  const read = (body: object, metatype: new () => object = PlanQuarterDto) => pipe.transform(body, { type: 'body', metatype });
  const quarter = { year: 2027, quarter: 1 };

  it('takes a date for each group, on a build and on laying the days out again', async () => {
    const groupDates = [{ groupId: GROUP, date: '2026-12-28' }];

    await expect(read({ ...quarter, groupDates })).resolves.toMatchObject({ ...quarter, groupDates });
    await expect(read({ groupDates }, PlanRoutingSettingsDto)).resolves.toMatchObject({ groupDates });
  });

  it('takes an empty list, which clears them, and none at all, which keeps them', async () => {
    await expect(read({ ...quarter, groupDates: [] })).resolves.toMatchObject({ groupDates: [] });
    expect(((await read(quarter)) as PlanQuarterDto).groupDates).toBeUndefined();
  });

  it.each([
    ['a date that is not written as one', [{ groupId: GROUP, date: 'Dec 28' }]],
    ['a group that is not an id', [{ groupId: '43', date: '2026-12-28' }]],
    ['a group with no date', [{ groupId: GROUP }]],
    ['anything else beside them', [{ groupId: GROUP, date: '2026-12-28', technicianId: GROUP }]],
    ['more than any template holds', Array.from({ length: 201 }, () => ({ groupId: GROUP, date: '2026-12-28' }))],
    ['something that is not a list', { groupId: GROUP, date: '2026-12-28' }],
  ])('refuses %s', async (_what, groupDates) => {
    await expect(read({ ...quarter, groupDates })).rejects.toMatchObject({ status: 400 });
  });
});
