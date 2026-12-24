/**
 * Which date each of a template's groups falls on, before a quarter is built:
 * what the Rebuild dialog's calendar shows (the office, 2026-12-24: "a calendar
 * on the rebuild where we can manually click the dates for the groups").
 *
 * The same order as `layoutEveryDay`: number by number from the first day, one
 * for each person out, round the groups with a date the office chose. It knows
 * nothing of move-outs, whose day takes the group nearest them or none, so what it says
 * for a group nobody chose a date for is where to expect it and not a promise.
 */

/** A group's date, chosen by the office. */
export interface GroupDate {
  groupId: string;
  /** `YYYY-MM-DD`. */
  date: string;
}

export interface GroupDay {
  /** `YYYY-MM-DD`. */
  date: string;
  /** How many groups can go out: the people out that day who have no day already. */
  room: number;
  /** A Monday kept for rescheduled visits: only a group chosen for it goes there. */
  keptFree?: boolean;
}

/**
 * The date of each group that has one, by its id; `groupIds` in number order.
 * A group left out has no day: the days ran out before its turn. One chosen for
 * a date with no room for it goes by its number like the rest, from that date on.
 */
export function groupDatesInOrder(
  groupIds: readonly string[],
  days: readonly GroupDay[],
  chosen: ReadonlyMap<string, string>,
): Map<string, string> {
  const dates = new Set(days.map((day) => day.date));
  const held = new Map([...chosen].filter(([, date]) => dates.has(date)));
  const waiting = [...groupIds];
  const placed = new Map<string, string>();
  for (const day of [...days].sort((one, other) => one.date.localeCompare(other.date))) {
    let room = day.room;
    const give = (groupId: string) => {
      waiting.splice(waiting.indexOf(groupId), 1);
      placed.set(groupId, day.date);
      room -= 1;
    };
    for (const groupId of waiting.filter((id) => held.get(id) === day.date)) {
      if (room > 0) give(groupId);
      else held.delete(groupId);
    }
    while (!day.keptFree && room > 0) {
      const next = waiting.find((id) => !held.has(id));
      if (next === undefined) break;
      give(next);
    }
  }
  return placed;
}
