'use client';

import type { WorkOrderSuggestionAssigned } from '@texasrenters/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useState, type DragEvent, type ReactNode } from 'react';
import { toast } from 'sonner';

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { sentToJobberWords } from '@/lib/jobber-day';
import { api } from '@/lib/api';
import { usePermissions } from '@/lib/auth';
import { businessToday } from '@/lib/clock';
import { formatDay } from '@/lib/format';
import { useAppVisitActions } from '@/lib/app-visit-actions';
import { useSaveVisitScheduleLater } from '@/lib/visit-schedule-later';

/**
 * A waiting work order's card dragged from the AI suggestions or the
 * Unscheduled panel onto the calendar (the office, 2026-12-16: "can we make it
 * like able to drag? in ai suggestion and unscheduled section?").
 *
 * Let go on a technician's column of the Day view it is theirs on that day.
 * Let go on a day of the Week or Month view, where a column is a day and not
 * a person, it goes to whoever the matcher suggested, on that day -- and one
 * with nobody suggested says to drop it on a technician.
 *
 * A drop assigns nothing by itself: it asks first, as "Assign as suggested"
 * does, because the technician is told the moment it is done. Then it is one
 * request to this app, which queues the day and the technician for Jobber
 * (2026-12-18) -- no AI or map provider is asked anything.
 *
 * Only for somebody who may assign. A work order not approved yet is dragged
 * as any other (the office, 2026-12-16: "doesnt matter if approve or not"):
 * the question says it is not approved, and placing it approves nothing.
 */

/** The card being dragged. */
export interface WaitingWork {
  inspectionId: string;
  /** How the question names it: the property, and its work order number. */
  title: string;
  /** Who the matcher would send and when, when it picked somebody. */
  suggested: { technician: { id: string; name: string }; date: string } | null;
  /** The maintenance app has not approved it yet: said in the question, and no reason not to place it. */
  unapproved?: boolean;
  /**
   * A visit of this app's own that was scheduled later (2026-12-22): who is still on it and the day it is
   * stored on. Dropped on the calendar it is put back there, as Jobber's card is -- its day, whoever it was
   * dropped on, and the mark taken off -- through the visit's own requests, and nothing is sent to Jobber.
   */
  later?: { technicianId: string | null; name: string | null; date: string };
}

export interface DropPerson {
  technicianId: string;
  name: string;
}

interface WaitingDrag {
  dragging: WaitingWork | null;
  /** The ground the card is over now: a technician's column, or a day. */
  over: string | null;
  start: (work: WaitingWork) => void;
  end: () => void;
  hover: (key: string) => void;
  /** `person` null: a day of the Week or Month view, which is nobody's. */
  drop: (person: DropPerson | null, date: string) => void;
}

const WaitingDragContext = createContext<WaitingDrag | null>(null);

/** Null where nothing can be dragged: outside the Schedule, or for somebody who may not assign. */
export const useWaitingDrag = () => useContext(WaitingDragContext);

/**
 * What follows the pointer while a card is dragged: a small card with the
 * work order's name, the size of one on the calendar (the office, 2026-12-17,
 * with a suggestion's whole card hanging from the pointer: "the size should
 * be like a small card when drag"). The browser's own picture is the element
 * picked up, and a suggestion is a card of a dozen lines that hid the column
 * it was being carried to.
 *
 * Drawn off the page for the browser to photograph, and taken away once it
 * has. Nothing where the browser cannot be given a picture.
 */
function showSmallCard(event: DragEvent<HTMLElement>, title: string) {
  if (typeof event.dataTransfer.setDragImage !== 'function') return;
  const card = document.createElement('div');
  card.textContent = title;
  card.className =
    'bg-card text-heading border-primary pointer-events-none fixed -top-96 -left-96 line-clamp-2 w-44 rounded-md border border-l-[3px] px-2 py-1 text-xs leading-tight font-medium shadow-md';
  document.body.appendChild(card);
  event.dataTransfer.setDragImage(card, 12, 12);
  setTimeout(() => card.remove(), 0);
}

/** What makes a panel's card draggable; nothing for one that cannot be. */
export function waitingCardDrag(waiting: WaitingDrag | null, work: WaitingWork | null, onStart?: () => void) {
  if (!waiting || !work) return {};
  return {
    draggable: true,
    onDragStart: (event: DragEvent<HTMLElement>) => {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', work.title);
      showSmallCard(event, work.title);
      onStart?.();
      waiting.start(work);
    },
    onDragEnd: waiting.end,
  };
}

/**
 * What makes a ground of the calendar take the card, while one is being
 * dragged; null otherwise, and the ground is as it was.
 */
export function waitingGround(waiting: WaitingDrag | null, key: string, person: DropPerson | null, date: string) {
  if (!waiting?.dragging) return null;
  return {
    lit: waiting.over === key,
    onDragOver: (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      if (waiting.over !== key) waiting.hover(key);
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      waiting.drop(person, date);
    },
  };
}

const AFFECTED = [
  ['admin', 'inspections'],
  ['admin', 'assignments'],
  ['admin', 'dashboard'],
  ['admin', 'jobber', 'day'],
  ['admin', 'work-order-matching', 'suggestions'],
] as const;

function usePlaceWaitingWorkOrder() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ inspectionId, technicianId, date }: { inspectionId: string; technicianId: string; date: string }) =>
      api<WorkOrderSuggestionAssigned>(`/api/v1/admin/work-order-matching/waiting/${inspectionId}/place`, {
        method: 'POST',
        body: JSON.stringify({ technicianId, date }),
      }),
    // Refused or not, the lists are read again: one refused is usually one somebody else has just taken.
    onSettled: () => {
      for (const queryKey of AFFECTED) void client.invalidateQueries({ queryKey });
    },
  });
}

export function WaitingDragProvider({ children }: { children: ReactNode }) {
  const canAssign = usePermissions().has('inspections:assign');
  const [dragging, setDragging] = useState<WaitingWork | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ work: WaitingWork; person: DropPerson; date: string } | null>(null);
  const place = usePlaceWaitingWorkOrder();
  const { edit, team } = useAppVisitActions();
  const saveLater = useSaveVisitScheduleLater();
  const [putting, setPutting] = useState(false);
  /** A visit scheduled later, put back: its day, who, then the mark off. Each its own change, as Edit visit makes them. */
  const putBack = async ({ work, person, date }: { work: WaitingWork; person: DropPerson; date: string }) => {
    const later = work.later!;
    setPutting(true);
    try {
      if (date !== later.date) await edit.mutateAsync({ inspectionId: work.inspectionId, scheduledAt: date });
      if (person.technicianId !== later.technicianId)
        await team.mutateAsync({ inspectionId: work.inspectionId, technicianId: person.technicianId, assigned: Boolean(later.technicianId) });
      await saveLater.mutateAsync({ inspectionId: work.inspectionId, later: false });
      toast.success(`${person.name} is on it for ${formatDay(date, 'long')}`, { description: 'It is back on the calendar.' });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'It could not be put on the schedule.');
    } finally {
      setPutting(false);
      setAsking(null);
    }
  };
  const busy = place.isPending || putting;

  const waiting: WaitingDrag = {
    dragging,
    over,
    start: setDragging,
    end: () => {
      setDragging(null);
      setOver(null);
    },
    hover: setOver,
    drop: (person, date) => {
      const work = dragging;
      setDragging(null);
      setOver(null);
      if (!work) return;
      const who =
        person ??
        (work.later?.technicianId ? { technicianId: work.later.technicianId, name: work.later.name ?? 'the technician' } : null) ??
        (work.suggested ? { technicianId: work.suggested.technician.id, name: work.suggested.technician.name } : null);
      if (!who) {
        toast.info('Drop it on a technician', {
          description: "Nobody is suggested for it. Open the day and drop it on a technician's column.",
        });
        return;
      }
      if (date < businessToday()) {
        toast.info('That day is already past', { description: 'Put it on today or a later day.' });
        return;
      }
      setAsking({ work, person: who, date });
    },
  };

  const differs =
    asking?.work.suggested &&
    (asking.work.suggested.technician.id !== asking.person.technicianId || asking.work.suggested.date !== asking.date)
      ? asking.work.suggested
      : null;

  return (
    <WaitingDragContext.Provider value={canAssign ? waiting : null}>
      {children}
      <AlertDialog onOpenChange={(open) => (open || busy ? undefined : setAsking(null))} open={Boolean(asking)}>
        {asking ? (
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                Put {asking.person.name} on it for {formatDay(asking.date, 'long')}?
              </AlertDialogTitle>
              <AlertDialogDescription>
                {asking.work.title}.{' '}
                {asking.work.later
                  ? 'It goes back on the calendar on that day. Nothing is sent to Jobber.'
                  : `${asking.person.name} is told, as for any assignment, and Jobber is sent the day and the technician.`}
                {asking.work.unapproved ? ' This work order is not approved yet, and putting somebody on it does not approve it.' : ''}
                {differs ? ` The matcher suggested ${differs.technician.name} on ${formatDay(differs.date, 'long')}.` : ''}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <Button disabled={busy} onClick={() => setAsking(null)} type="button" variant="outline">
                Cancel
              </Button>
              <Button
                disabled={busy}
                onClick={() =>
                  asking.work.later
                    ? void putBack(asking)
                    : place.mutate(
                    { inspectionId: asking.work.inspectionId, technicianId: asking.person.technicianId, date: asking.date },
                    {
                      onSuccess: (done) =>
                        toast.success(`${done.technician.name} is on it for ${formatDay(done.date, 'long')}`, {
                          description: sentToJobberWords(done.sentToJobber),
                        }),
                      onError: (error) =>
                        toast.error(error instanceof Error ? error.message : 'It could not be put on the schedule.', {
                          description: 'Nobody was assigned.',
                        }),
                      onSettled: () => setAsking(null),
                    },
                  )
                }
                type="button"
              >
                {busy ? 'Assigning…' : 'Assign'}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>
    </WaitingDragContext.Provider>
  );
}
