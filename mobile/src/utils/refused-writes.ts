import type { RefusedWrite } from '../storage/write-refusals';

/**
 * What a job's refused held writes were, in the words of what the technician
 * pressed (2026-12-02). See `write-refusals`.
 *
 * Grouped by kind: a job Jobber closed can have its start, every area's
 * submission and thirty checklist answers refused at once, and that is a few
 * lines to read, not forty boxes.
 */
type Words = {
  one: (area: string | null) => string;
  many: (count: number) => string;
  /** One entry per area, so up to a few areas are named rather than counted. */
  perArea?: boolean;
};

const WORDS: Record<string, Words> = {
  'job-start': { one: () => 'Start job', many: () => 'Start job' },
  'room-complete': {
    one: (area) => `Submit Evidence for ${area ?? 'an area'}`,
    many: (count) => `Submit Evidence for ${count} areas`,
    perArea: true,
  },
  'job-services': { one: () => 'The job’s checklist', many: () => 'The job’s checklist' },
  'job-no-access': { one: () => 'Could not get in', many: () => 'Could not get in' },
  'room-skip': { one: (area) => `Skipping ${area ?? 'an area'}`, many: (count) => `Skipping ${count} areas`, perArea: true },
  'room-reopen': {
    one: (area) => `Change Evidence for ${area ?? 'an area'}`,
    many: (count) => `Change Evidence for ${count} areas`,
    perArea: true,
  },
  'room-note': { one: (area) => `The note on ${area ?? 'an area'}`, many: (count) => `Notes on ${count} areas`, perArea: true },
  'room-confirm-summary': {
    one: (area) => `Confirming the summary for ${area ?? 'an area'}`,
    many: (count) => `Confirming the summaries for ${count} areas`,
    perArea: true,
  },
  'checklist-assessment': {
    one: (area) => (area ? `A checklist answer in ${area}` : 'A checklist answer'),
    many: (count) => `${count} checklist answers`,
  },
  'room-replace-evidence': {
    one: (area) => (area ? `Removing replaced photos in ${area}` : 'Removing replaced photos'),
    many: (count) => `Removing replaced photos, ${count} times`,
  },
};

/** Start job first, then the areas' submissions: the order they matter in. */
const ORDER = Object.keys(WORDS);
/** Up to this many areas are named; more are counted. */
const NAMED_AREAS = 3;

const named = (names: string[]) =>
  names.length === 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

export function refusedWritesSummary(rows: readonly RefusedWrite[]): { lines: string[]; reasons: string[] } {
  const byKind = new Map<string, RefusedWrite[]>();
  for (const row of rows) byKind.set(row.kind, [...(byKind.get(row.kind) ?? []), row]);
  const kinds = [...byKind.keys()].sort((left, right) => {
    const rank = (kind: string) => (ORDER.includes(kind) ? ORDER.indexOf(kind) : ORDER.length);
    return rank(left) - rank(right);
  });
  const lines = kinds.map((kind) => {
    const group = byKind.get(kind) ?? [];
    const words = WORDS[kind];
    if (!words) return group.length === 1 ? 'Something else saved on this phone' : `${group.length} other things saved on this phone`;
    if (group.length === 1) return words.one(group[0]?.roomName ?? null);
    const names = group.map((row) => row.roomName).filter((name): name is string => Boolean(name));
    if (words.perArea && names.length === group.length && names.length <= NAMED_AREAS) return words.one(named(names));
    return words.many(group.length);
  });
  // What the server said, once each: forty refusals of a closed job share one reason.
  const reasons = [...new Set(rows.map((row) => row.reason))].slice(0, 2);
  return { lines, reasons };
}
