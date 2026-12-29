import { JobberTaskPlaceService, placeFromCensus, placeFromPhoton, taskAddressLine } from '../src/integrations/jobber/jobber-task-place.service';

/**
 * Where one of Jobber's tasks is, for the Schedule's map (the office,
 * 2026-12-29, with "Pick up Materials" at a supply store: "in jobber it shows
 * the address of the home depot ... in inspection not"). Addresses are a
 * store's, public; the database and both lookups are stubs.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-29T18:00:00.000Z');
const STORE = { street1: '18251 Gulf Freeway', street2: null, city: 'Webster', province: 'Texas', postalCode: '77598' };
const LINE = '18251 Gulf Freeway, Webster, Texas 77598';

type Row = Record<string, unknown>;
const task = (id: string, over: Row = {}, address: Row | null = STORE): Row => ({
  id,
  payload: { id: `jt-${id}`, title: 'Pick up Materials', startAt: '2026-12-29T15:00:00Z', property: address ? { id: 'p-1', address } : null },
  placeAddress: null,
  placeLatitude: null,
  placeLongitude: null,
  placeCheckedAt: null,
  ...over,
});

/** `'OUTAGE'`: neither service could be asked. */
function harness(rows: Row[], found: { latitude: number; longitude: number } | null | 'OUTAGE' = { latitude: 29.5572, longitude: -95.153 }) {
  const answer = found === 'OUTAGE' ? undefined : found;
  const writes: { ids: string[]; data: Row }[] = [];
  const db = {
    jobberTask: {
      findMany: jest.fn(async ({ where }: { where: Row }) =>
        'placeAddress' in where
          ? rows.filter((row) => (where.placeAddress as { in: string[] }).in.includes(row.placeAddress as string) && row.placeLatitude !== null)
          : rows,
      ),
      updateMany: jest.fn(async ({ where, data }: { where: { id: { in: string[] } }; data: Row }) => void writes.push({ ids: where.id.in, data })),
    },
  };
  const service = new JobberTaskPlaceService(db as never);
  const lookUp = jest.spyOn(service, 'lookUp').mockImplementation(async () => answer);
  return { service, lookUp, writes };
}

describe('where a Jobber task is', () => {
  it('is looked up once for an address, and kept on every task at it', async () => {
    const { service, lookUp, writes } = harness([task('a'), task('b'), task('c', {}, null)]);
    expect(await service.placePending(ORG, NOW)).toEqual({ placed: 2, asked: 1 });
    expect(lookUp).toHaveBeenCalledTimes(1);
    expect(lookUp).toHaveBeenCalledWith(LINE, STORE);
    expect(writes).toEqual([
      { ids: ['a', 'b'], data: { placeAddress: LINE, placeLatitude: 29.5572, placeLongitude: -95.153, placeCheckedAt: NOW } },
    ]);
  });

  it('is not asked about again once it has an answer: a run over the same tasks asks nothing', async () => {
    const placed = { placeAddress: LINE, placeLatitude: 29.5572, placeLongitude: -95.153, placeCheckedAt: NOW };
    const { service, lookUp, writes } = harness([task('a', placed), task('b', placed)]);
    expect(await service.placePending(ORG, NOW)).toEqual({ placed: 0, asked: 0 });
    expect(lookUp).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it('is copied from another task at the same address without asking', async () => {
    const placed = { placeAddress: LINE, placeLatitude: 29.5572, placeLongitude: -95.153, placeCheckedAt: NOW };
    const { service, lookUp, writes } = harness([task('old', placed), task('new')]);
    expect(await service.placePending(ORG, NOW)).toEqual({ placed: 1, asked: 0 });
    expect(lookUp).not.toHaveBeenCalled();
    expect(writes[0]).toMatchObject({ ids: ['new'], data: { placeLatitude: 29.5572, placeLongitude: -95.153 } });
  });

  it('writes down an address found nowhere, and does not ask about it again for a week', async () => {
    const first = harness([task('a')], null);
    await first.service.placePending(ORG, NOW);
    expect(first.writes[0]!.data).toEqual({ placeAddress: LINE, placeLatitude: null, placeLongitude: null, placeCheckedAt: NOW });

    const missed = { placeAddress: LINE, placeCheckedAt: new Date(NOW.getTime() - 3 * 86_400_000) };
    const soon = harness([task('a', missed)]);
    await soon.service.placePending(ORG, NOW);
    expect(soon.lookUp).not.toHaveBeenCalled();

    const later = harness([task('a', { placeAddress: LINE, placeCheckedAt: new Date(NOW.getTime() - 8 * 86_400_000) })]);
    await later.service.placePending(ORG, NOW);
    expect(later.lookUp).toHaveBeenCalledTimes(1);
  });

  it('looks an address up again when Jobber changes it', async () => {
    const { service, lookUp } = harness([task('a', { placeAddress: '1 Old Rd, Webster, Texas 77598', placeLatitude: 29.5, placeLongitude: -95.1, placeCheckedAt: NOW })]);
    await service.placePending(ORG, NOW);
    expect(lookUp).toHaveBeenCalledWith(LINE, STORE);
  });

  it('writes nothing when neither service could be asked, so the next run asks again', async () => {
    const { service, writes } = harness([task('a')], 'OUTAGE');
    expect(await service.placePending(ORG, NOW)).toEqual({ placed: 0, asked: 1 });
    expect(writes).toEqual([]);
  });

  it('asks about five addresses a run at most, however many tasks there are', async () => {
    const rows = Array.from({ length: 12 }, (_, index) => task(`t-${index}`, {}, { ...STORE, street1: `${100 + index} Gulf Freeway` }));
    const { service, lookUp } = harness(rows);
    expect((await service.placePending(ORG, NOW)).asked).toBe(5);
    expect(lookUp).toHaveBeenCalledTimes(5);
  });
});

describe('reading the two services', () => {
  it('takes OpenStreetMap’s building only for the house number asked for, longitude first', () => {
    const body = {
      features: [
        { properties: { housenumber: '18201', postcode: '77598' }, geometry: { coordinates: [-95.15, 29.55] } },
        { properties: { housenumber: '18251', postcode: '77598' }, geometry: { coordinates: [-95.1530212, 29.5572473] } },
      ],
    };
    expect(placeFromPhoton(body, '18251', '77598')).toEqual({ latitude: 29.5572473, longitude: -95.1530212 });
    expect(placeFromPhoton(body, '18251', '77001')).toBeNull();
    expect(placeFromPhoton(body, '999', null)).toBeNull();
    expect(placeFromPhoton('nothing', '18251', null)).toBeNull();
  });

  it('reads Census with x as the longitude, and no match or 0,0 as nowhere', () => {
    expect(placeFromCensus({ result: { addressMatches: [{ coordinates: { x: -95.156, y: 29.556 } }] } })).toEqual({ latitude: 29.556, longitude: -95.156 });
    expect(placeFromCensus({ result: { addressMatches: [] } })).toBeNull();
    expect(placeFromCensus({ result: { addressMatches: [{ coordinates: { x: 0, y: 0 } }] } })).toBeNull();
  });

  it('writes a task’s address on one line', () => {
    expect(taskAddressLine(STORE)).toBe(LINE);
    expect(taskAddressLine(null)).toBeNull();
  });
});
