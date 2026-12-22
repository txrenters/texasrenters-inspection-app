import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The booking index is raw SQL, because Prisma can express neither a partial
 * index nor NULLS NOT DISTINCT. Nothing in the type system protects it, so its
 * two load-bearing properties are asserted against the migration file itself.
 *
 * Both have a specific failure attached. Widening the predicate to every
 * non-terminal status breaks reopening — COMPLETED is reopenable, and terminal
 * work deliberately does not clash, so a completed visit and a newly booked one
 * can share a day until somebody reopens the completed one. Dropping NULLS NOT
 * DISTINCT silently exempts every "entire property" booking, which has no unit,
 * from the only constraint meant to cover it.
 */
const RAW = readFileSync(
  join(
    __dirname,
    '..',
    'prisma',
    'migrations',
    '202608310006_inspection_booking_unique',
    'migration.sql',
  ),
  'utf8',
);

/**
 * The executable statement, with `--` comments stripped.
 *
 * The comments deliberately quote the predicate this index rejects
 * (`status NOT IN (...)`) to explain why, so asserting against the raw file
 * matches the explanation rather than the index.
 */
const MIGRATION = RAW.split(/\r?\n/)
  .filter((line) => !line.trimStart().startsWith('--'))
  .join('\n');

describe('inspection booking index', () => {
  it('is scoped to SCHEDULED, so reopening a completed inspection cannot collide', () => {
    expect(MIGRATION).toMatch(/WHERE\s+status\s*=\s*'SCHEDULED'/i);
    expect(MIGRATION).not.toMatch(/status\s+NOT\s+IN/i);
  });

  it('treats NULLs as equal, or an entire-property booking escapes it', () => {
    expect(MIGRATION).toMatch(/NULLS\s+NOT\s+DISTINCT/i);
  });

  it('keys on the same columns the application rule compares', () => {
    for (const column of [
      'organizationId',
      'propertywareBuildingId',
      'propertywareUnitId',
      'inspectionType',
      'scheduledAt',
    ])
      expect(MIGRATION).toContain(`"${column}"`);
  });

  it('is named, because the 409 mapping matches on that name', () => {
    // admin.service maps P2002 to DUPLICATE_INSPECTION only for this index;
    // renaming it here without renaming it there turns a 409 back into a 500.
    expect(MIGRATION).toContain('Inspection_scheduled_booking_key');
  });
});

/** The index as it stands now: the last migration to re-create it, comments stripped. */
const NOW = readFileSync(
  join(__dirname, '..', 'prisma', 'migrations', '202612220002_repair_jobs_share_a_day', 'migration.sql'),
  'utf8',
)
  .split(/\r?\n/)
  .filter((line) => !line.trimStart().startsWith('--'))
  .join('\n');

// The office, 2026-12-22, refused a second job at one address: "doesnt matter if the same, user can still
// assigned". The rule in code stands aside for a repair job (`sameDayRuleHolds`); the index has to as well,
// or the second one is refused by the database as a clash nobody can find.
describe('the booking index as re-created for repair jobs', () => {
  it('leaves every repair job out, and the work orders of the maintenance app as before', () => {
    expect(NOW).toMatch(/"inspectionType"\s+NOT\s+IN\s*\('MAINTENANCE',\s*'PEST_CONTROL'\)/);
    expect(NOW).toMatch(/"source"\s*<>\s*'WORK_ORDER'/);
  });

  it('keeps what the first one was written for: the name, SCHEDULED only, NULLs equal, the same columns', () => {
    expect(NOW).toContain('CREATE UNIQUE INDEX "Inspection_scheduled_booking_key"');
    expect(NOW).toMatch(/WHERE\s+status\s*=\s*'SCHEDULED'/i);
    expect(NOW).not.toMatch(/status\s+NOT\s+IN/i);
    expect(NOW).toMatch(/NULLS\s+NOT\s+DISTINCT/i);
    for (const column of ['organizationId', 'propertywareBuildingId', 'propertywareUnitId', 'inspectionType', 'scheduledAt'])
      expect(NOW).toContain(`"${column}"`);
  });
});
