/**
 * A work order's visit clock (the office, 2026-12-21: "can we add pause in
 * time?"): what the technician's presses of Pause and Resume come to.
 *
 * The presses are stored one a row (`VisitClockEvent`); a pause is a PAUSE and
 * the RESUME after it. One still open has no end: whoever reads it ends it at
 * the visit's own end, or at now while the visit runs.
 */

export const VISIT_CLOCK_KINDS = ['START', 'PAUSE', 'RESUME', 'COMPLETE'] as const;
export type VisitClockKind = (typeof VISIT_CLOCK_KINDS)[number];

export interface VisitPause {
  startedAt: string;
  /** Null while the visit is still paused. */
  endedAt: string | null;
}

/**
 * The pauses, oldest first, from the presses in the order they were made. A
 * second PAUSE before a RESUME is the same pause, and a RESUME with nothing
 * paused is nothing: two phones, or a press sent twice, cannot make time
 * disappear or count twice.
 */
export function visitPauses(events: readonly { kind: string; at: Date }[]): VisitPause[] {
  const pauses: VisitPause[] = [];
  let open: VisitPause | null = null;
  for (const event of events) {
    if (event.kind === 'PAUSE' && !open) {
      open = { startedAt: event.at.toISOString(), endedAt: null };
      pauses.push(open);
    } else if (event.kind === 'RESUME' && open) {
      open.endedAt = event.at.toISOString();
      open = null;
    }
  }
  return pauses;
}

/** Whether the last press left the visit paused. */
export function visitIsPaused(events: readonly { kind: string; at: Date }[]): boolean {
  return visitPauses(events).some((pause) => pause.endedAt === null);
}
