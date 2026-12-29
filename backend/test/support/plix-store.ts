import { randomUUID } from 'node:crypto';

import type { PrismaService } from '../../src/common/prisma.service';

/**
 * The cameras' tables, held in memory for their specs: enough of Prisma's
 * filters for the queries they make, so what a spec proves is what was written
 * down and not which calls were made.
 */

export type Row = Record<string, unknown>;
type Where = Record<string, unknown>;

const plain = (value: unknown) => (value instanceof Date ? value.getTime() : value);

function fits(row: Row, where: Where = {}): boolean {
  return Object.entries(where).every(([field, wanted]) => {
    if (wanted === undefined) return true;
    if (field === 'OR') return (wanted as Where[]).some((each) => fits(row, each));
    // A compound unique key is written as one field holding its parts.
    if (!(field in row) && wanted && typeof wanted === 'object') return fits(row, wanted as Where);
    const value = plain(row[field] ?? null);
    if (wanted === null || typeof wanted !== 'object' || wanted instanceof Date) return value === plain(wanted);
    return Object.entries(wanted as Where).every(([test, against]) => {
      const bound = plain(against) as number;
      if (test === 'not') return value !== bound;
      if (value === null) return false;
      if (test === 'gte') return (value as number) >= bound;
      if (test === 'gt') return (value as number) > bound;
      if (test === 'lte') return (value as number) <= bound;
      if (test === 'lt') return (value as number) < bound;
      throw new Error(`plix-store does not know the filter "${test}"`);
    });
  });
}

interface Query {
  where?: Where;
  data?: Row | Row[];
  create?: Row;
  update?: Row;
  include?: Where;
  select?: Where;
  orderBy?: Record<string, 'asc' | 'desc'>;
  distinct?: string[];
  take?: number;
}

function table(defaults: () => Row, unique: string[], related: (row: Row, query: Query) => Row = () => ({})) {
  const rows: Row[] = [];
  const out = (row: Row, query: Query = {}): Row => ({ ...row, ...related(row, query) });
  const taken = (data: Row) => unique[0] !== 'id' && rows.some((row) => unique.every((field) => row[field] === data[field]));
  const add = (data: Row): Row => {
    if (taken(data)) throw new Error(`Unique constraint: ${unique.join(', ')}`);
    const row: Row = { id: randomUUID(), createdAt: new Date(), ...defaults(), ...data };
    rows.push(row);
    return row;
  };
  const order = (left: unknown, right: unknown) => {
    const [a, b] = [plain(left), plain(right)];
    return typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b));
  };
  const found = (query: Query) => {
    let list = rows.filter((row) => fits(row, query.where));
    const [by, direction] = Object.entries(query.orderBy ?? {})[0] ?? [];
    if (by) list = [...list].sort((a, b) => order(a[by], b[by]) * (direction === 'desc' ? -1 : 1));
    if (query.distinct) {
      const seen = new Set<string>();
      list = list.filter((row) => {
        const key = JSON.stringify(query.distinct!.map((field) => row[field]));
        return seen.has(key) ? false : seen.add(key);
      });
    }
    return query.take ? list.slice(0, query.take) : list;
  };
  const one = async (query: Query = {}): Promise<Row | null> => {
    const [row] = found(query);
    return row ? out(row, query) : null;
  };
  return {
    rows,
    findMany: async (query: Query = {}) => found(query).map((row) => out(row, query)),
    findFirst: one,
    findUnique: one,
    create: async ({ data }: Query) => ({ ...add(data as Row) }),
    createMany: async ({ data }: Query) => {
      const before = rows.length;
      for (const each of data as Row[]) if (!taken(each)) add(each);
      return { count: rows.length - before };
    },
    update: async ({ where, data }: Query) => {
      const row = rows.find((each) => fits(each, where));
      if (!row) throw new Error('Record to update not found.');
      return { ...Object.assign(row, data) };
    },
    updateMany: async ({ where, data }: Query) => {
      const list = rows.filter((row) => fits(row, where));
      for (const row of list) Object.assign(row, data);
      return { count: list.length };
    },
    upsert: async ({ where, create, update }: Query) => {
      const row = rows.find((each) => fits(each, where));
      return { ...(row ? Object.assign(row, update) : add(create!)) };
    },
  };
}

export function plixStore(technicians: { id: string; displayName: string }[] = []) {
  const plixShift = table(
    () => ({ personId: null, personName: null, startedAfter: null, endedAt: null }),
    ['id'],
    (row): Row => ({ camera: { name: plixCamera.rows.find((camera) => camera.id === row.cameraId)?.name } }),
  );
  const plixCamera = table(
    () => ({ personId: null, personName: null, recordingSince: null, lastSeenAt: null }),
    ['organizationId', 'plixDeviceId'],
    (row, { include }): Row => {
      const { shifts } = (include ?? {}) as { shifts?: Query };
      return shifts ? { shifts: plixShift.rows.filter((shift) => shift.cameraId === row.id && fits(shift, shifts.where)).slice(0, shifts.take) } : {};
    },
  );
  const tables = {
    plixReading: table(() => ({ lastReadAt: null, problemCode: null }), ['organizationId']),
    plixCamera,
    plixShift,
    plixLiveView: table(() => ({ endedAt: null }), ['id']),
    plixTechnicianMatch: table(
      () => ({ matchedById: null }),
      ['organizationId', 'holderKey'],
      (row): Row => ({ technician: technicians.find((technician) => technician.id === row.technicianId) }),
    ),
    auditLog: table(() => ({}), ['id']),
    userProfile: { findMany: async () => technicians.map((technician) => ({ ...technician })) },
  };
  const prisma = {
    ...tables,
    $transaction: async (work: ((tx: typeof tables) => Promise<unknown>) | Promise<unknown>[]) =>
      typeof work === 'function' ? work(tables) : Promise.all(work),
  };
  return { ...tables, prisma: prisma as unknown as PrismaService };
}
