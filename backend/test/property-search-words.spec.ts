import { AdminService } from '../src/admin/admin.service';
import type { PropertyListQueryDto } from '../src/admin/admin.dto';
import type { AuthenticatedUser } from '../src/common/auth';

/**
 * The search of the Schedule's new job window, and of Properties (the office,
 * 2026-12-28, with Jobber's search beside ours): "6850 n fry" found "6850
 * North Fry Road" in Jobber and nothing of it here. The line typed had been
 * looked for as one run of letters in each field, and "6850 n fry" is not a
 * run inside "6850 North Fry Road". Every address here is invented.
 */

const user = {
  id: '00000000-0000-4000-8000-000000000001',
  organizationId: '00000000-0000-4000-8000-000000000002',
} as AuthenticatedUser;

const query = (search: string) => ({ page: 1, pageSize: 10, search }) as PropertyListQueryDto;

function build() {
  const findMany = jest.fn().mockResolvedValue([]);
  const prisma = { propertywareBuilding: { findMany, count: jest.fn().mockResolvedValue(0) } };
  const service = new AdminService(prisma as never, {} as never);
  return { service, findMany };
}

const whereOf = (findMany: jest.Mock) => findMany.mock.calls[0][0].where;
const has = (word: string) => ({ contains: word, mode: 'insensitive' });

describe('searching properties by what was typed', () => {
  it('needs every word, each found somewhere, not the line as one run', async () => {
    const { service, findMany } = build();
    await service.properties(user, query('6850 n sample'));

    const where = whereOf(findMany);
    expect(where.OR).toBeUndefined();
    expect(where.AND).toHaveLength(3);
    const [number, north, street] = where.AND;
    expect(number.OR).toContainEqual({ addressLine1: has('6850') });
    expect(street.OR).toEqual(expect.arrayContaining([{ name: has('sample') }, { addressLine1: has('sample') }, { city: has('sample') }]));
    // "n" is North in either spelling, so "6850 n sample" finds "6850 North Sample Road".
    expect(north.OR).toEqual(expect.arrayContaining([{ addressLine1: has('n') }, { addressLine1: has('north') }]));
  });

  it('finds Road for rd, and is not thrown by a comma or two spaces', async () => {
    const { service, findMany } = build();
    await service.properties(user, query(' sample  rd, katy'));

    const [, road, city] = whereOf(findMany).AND;
    expect(road.OR).toEqual(expect.arrayContaining([{ addressLine1: has('rd') }, { addressLine1: has('road') }]));
    expect(city.OR).toContainEqual({ city: has('katy') });
  });

  it('still reads only this organization’s active properties', async () => {
    const { service, findMany } = build();
    await service.properties(user, query('sample'));
    expect(whereOf(findMany)).toMatchObject({ organizationId: user.organizationId, isActive: true });
  });
});
