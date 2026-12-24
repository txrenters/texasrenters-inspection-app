import { type GroupDate, type Quarter, holidayName, quarterEnd } from '@texasrenters/shared';

import { ApplicationError } from '../common/errors';
import type { TemplateForPlanning } from './group-template.service';

/**
 * The dates the office chose for a template's groups in the Rebuild dialog
 * (2026-12-24: "a calendar on the rebuild where we can manually click the dates
 * for the groups too if we have to"), kept on the plan as `[{ groupId, date }]`.
 */

/** What the plan holds, read back from its JSON column. Anything else in it is nothing. */
export function storedGroupDates(value: unknown): GroupDate[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    const { groupId, date } = (entry ?? {}) as Partial<GroupDate>;
    return typeof groupId === 'string' && typeof date === 'string' ? [{ groupId, date }] : [];
  });
}

/**
 * The dates asked for, checked against the template and the plan's days.
 *
 * Refused rather than dropped, unlike the ones a plan already holds: the office
 * has just clicked them, and a quarter built on some other date than the one
 * clicked would look like it had listened.
 */
export function askedGroupDates(
  asked: readonly GroupDate[],
  {
    template,
    quarter,
    openDays,
    from,
    people,
  }: {
    template: Pick<TemplateForPlanning, 'groups'> | null;
    quarter: Quarter;
    /** The plan's working days, the Mondays kept for rescheduled visits among them. */
    openDays: readonly string[];
    /** The first day this build may give a visit. */
    from: string;
    /** How many people go out in a day: a group each. */
    people: number;
  },
): GroupDate[] {
  const refuse = (message: string): never => {
    throw new ApplicationError(422, 'INVALID_GROUP_DATES', message);
  };
  if (asked.length === 0) return [];
  if (!template) return refuse('Dates can only be chosen for the groups of a group template.');
  const groups = new Map(template.groups.map((group) => [group.id, group]));
  const open = new Set(openDays);
  const on = new Map<string, number>();
  const seen = new Set<string>();
  for (const { groupId, date } of asked) {
    const group = groups.get(groupId);
    if (!group)
      return refuse('This template’s groups have changed since you opened it. Close this window, open it again and choose the dates once more.');
    if (seen.has(groupId)) return refuse(`Group ${group.position} was given two dates.`);
    seen.add(groupId);
    if (!open.has(date)) return refuse(`Group ${group.position} cannot go on ${date}: ${whyClosed(date, quarter, openDays[0])}.`);
    if (date < from) return refuse(`Group ${group.position} cannot go on ${date}: this build starts on ${from}.`);
    on.set(date, (on.get(date) ?? 0) + 1);
    if (on.get(date)! > people)
      return refuse(
        `${date} was given more groups than the ${people} ${people === 1 ? 'technician' : 'technicians'} going out: one group each in a day.`,
      );
  }
  return [...asked].sort((one, other) => groups.get(one.groupId)!.position - groups.get(other.groupId)!.position);
}

/** Why a date is no day of the plan, for the refusal above. */
function whyClosed(date: string, quarter: Quarter, firstDay: string | undefined): string {
  const day = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date) return 'it is not a date';
  if (day.getUTCDay() === 0 || day.getUTCDay() === 6) return 'it is a weekend';
  if (date >= quarterEnd(quarter).toISOString().slice(0, 10)) return 'it is after the quarter';
  const holiday = holidayName(date);
  if (holiday) return `it is ${holiday}`;
  return firstDay && date < firstDay ? 'it is before the plan starts' : 'the office is closed that day';
}

/**
 * The plan's own dates that still stand: for a group the template has, on a day
 * the plan has. The rest go by their number -- a nightly rebuild has nobody to
 * ask -- and are gone from the plan with this build.
 */
export function keptGroupDates(
  stored: readonly GroupDate[],
  { template, openDays }: { template: Pick<TemplateForPlanning, 'groups'> | null; openDays: readonly string[] },
): GroupDate[] {
  const groups = new Set((template?.groups ?? []).map((group) => group.id));
  const open = new Set(openDays);
  return stored.filter(({ groupId, date }) => groups.has(groupId) && open.has(date));
}
