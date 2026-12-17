import type { WorkOrderSuggestion } from '@texasrenters/shared';

import { formatScheduledDate } from '@/lib/format';

/** A suggestion somebody can act on: a technician was picked, and the work order is approved. */
export const isReady = (item: WorkOrderSuggestion) => item.kind === 'SUGGESTED' && Boolean(item.technician) && item.approved;

/** Why the suggested day, in the office's words. */
export function dayWords(item: WorkOrderSuggestion): string {
  const beside = item.near ? `beside ${item.near.property}, ${item.near.miles} mi away` : null;
  if (item.emergency)
    return item.overdue
      ? `Created ${formatScheduledDate(item.created)}: an emergency is done the same day`
      : ['An emergency is done the day it is created', beside].filter(Boolean).join(', ');
  const due = `due by ${formatScheduledDate(item.dueBy)}`;
  if (item.overdue) return `Was ${due}: the first day now possible`;
  if (item.dayRule === 'CLUSTER' && item.near)
    return `${item.technician?.name ?? 'The technician'} is ${item.near.miles} mi away that day, at ${item.near.property} · ${due}`;
  return `The first day the rules allow, with nothing of theirs nearby · ${due}`;
}
