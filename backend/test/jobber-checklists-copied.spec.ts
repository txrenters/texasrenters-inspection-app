import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { checklistInputSchema, checklistQuestionCount } from '@texasrenters/shared';

/**
 * Jobber's two checklists, copied into this app's own by a migration (the
 * office, 2026-12-22: "clones this also"). The copy is SQL holding JSON, which
 * nothing typechecks, so it is read back here and held to the rules every
 * checklist made in the editor is held to -- one that failed them would be
 * read with its bad lines left out, and nobody would be told.
 */
const SQL = readFileSync(
  join(__dirname, '..', 'prisma', 'migrations', '202612220006_jobber_checklists_copied', 'migration.sql'),
  'utf8',
);

const copied = [...SQL.matchAll(/SELECT gen_random_uuid\(\), o\."id", '([^']+)', (true|false), \$items\$([\s\S]*?)\$items\$::jsonb/g)].map(
  ([, name, auto, items]) => ({ name: name!, autoAttachJobs: auto === 'true', items: JSON.parse(items!) as unknown[] }),
);

describe('Jobber’s checklists as copied', () => {
  it('is the two Jobber’s account has, and only Maintenance goes on new jobs by itself', () => {
    expect(copied.map((checklist) => [checklist.name, checklist.autoAttachJobs])).toEqual([
      ['Maintenance', true],
      ['HVAC Inspection', false],
    ]);
  });

  it('passes the rules a checklist made in the editor is held to, whole', () => {
    for (const checklist of copied) {
      const parsed = checklistInputSchema.safeParse(checklist);
      expect(parsed.success ? null : parsed.error.issues[0]).toBeNull();
      // Nothing was trimmed or dropped on the way through: what is stored is what is read.
      expect(parsed.data).toEqual(checklist);
    }
  });

  it('has Maintenance as four jobs of a description to pick, the time spent, and anything else', () => {
    const maintenance = copied[0]!;
    const parsed = checklistInputSchema.parse(maintenance);
    expect(parsed.items.filter((item) => item.kind === 'SECTION').map((item) => item.label)).toEqual(['Job#1:', 'Job#2:', 'Job#3:', 'Job#4:']);
    expect(checklistQuestionCount(parsed.items)).toBe(12);
    expect(parsed.items.slice(1, 4).map((item) => [item.kind, item.label])).toEqual([
      ['DROPDOWN', 'Description:'],
      ['SHORT_ANSWER', 'Time Spent:'],
      ['LONG_ANSWER', 'Other Job Description, please type:'],
    ]);
    expect(parsed.items[1]!.options).toHaveLength(29);
    expect(parsed.items[1]!.options).toContain('Installed Code Work "C" Ring');
  });

  it('has HVAC Inspection as its nine sections, with the two things it asks to pick', () => {
    const parsed = checklistInputSchema.parse(copied[1]!);
    expect(parsed.items.filter((item) => item.kind === 'SECTION').map((item) => item.label)).toEqual([
      'Filter Size',
      'Thermostat',
      'A/C Unit',
      'Coil Guards',
      'Inlet/Outlet Lines',
      'Attic',
      'Drip Pan',
      'Media Filter',
      'Furnace',
    ]);
    expect(checklistQuestionCount(parsed.items)).toBe(13);
    expect(parsed.items.filter((item) => item.kind === 'DROPDOWN').map((item) => [item.label, item.options])).toEqual([
      ['Refrigerant Type', ['R-22', 'R-410A']],
      ['Install', ['Existing Float Switch', 'Installed a new Float Switch']],
    ]);
  });

  it('gives one to an organization only where it has none by that name, so running beside a hand-made one adds no second', () => {
    expect(SQL.match(/WHERE NOT EXISTS/g)).toHaveLength(2);
    expect(SQL).toContain(`lower(c."name") = lower('Maintenance')`);
    expect(SQL).toContain(`lower(c."name") = lower('HVAC Inspection')`);
  });
});
