import { z } from 'zod';

import { areNotificationsEnabled } from '../stores/preferences.store';
import { ApiConnectionError, peekApiRecord, storeApiRecord } from '../storage/offline-record-cache';
import { texasToday } from '../utils/job-day';
import {
  arrivalToStart,
  locationTimerStep,
  settled,
  type TimerEvent,
  type TimerFix,
  type TimerState,
  type TimerVisit,
} from '../utils/location-timer';

/**
 * The location timer at work (the office, 2026-12-21: "Automatic, like
 * Jobber"): arriving at one of today's work orders starts its timer, or
 * resumes it, and says "You've arrived"; leaving pauses it and says "You've
 * left". It never completes a visit -- that stays a press.
 *
 * Fed by the fixes the shift's own recording already delivers, so it asks the
 * phone for nothing more: no geofence, no second recording, no new permission.
 * It therefore works when that recording does -- in office hours, with
 * location allowed -- and not otherwise.
 *
 * What it does is what the buttons do: the same start, and the same Pause and
 * Resume, so the server's rules and its record of each press are the same.
 * Only work orders, only ones booked for today, and one timer for one arrival.
 * A change it could not send (no signal) is tried again on the next fix; one
 * the server refuses (the visit is done, or no longer theirs) is let go.
 */

const VISITS_KEY = 'location-timer:visits';
const STATE_KEY = 'location-timer:state';

const visitsSchema = z.array(
  z.object({ id: z.string(), latitude: z.number(), longitude: z.number(), address: z.string(), day: z.string() }),
);
const stateSchema = z.record(z.string(), z.object({ inside: z.boolean(), since: z.number().nullable() }));

/** The work orders to watch, as Home last had them. */
export async function saveTimerVisits(visits: readonly TimerVisit[]): Promise<void> {
  await storeApiRecord(VISITS_KEY, visitsSchema, visits).catch(() => undefined);
}

const listeners = new Set<(visitId: string) => void>();
/** Told when the timer has started, resumed or paused a visit, so a screen showing it reads it again. */
export function onLocationTimerChange(listener: (visitId: string) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

async function notify(title: string, body: string, inspectionId: string) {
  try {
    if (!areNotificationsEnabled()) return;
    const { loadNotifications } = await import('../realtime/notifications');
    const Notifications = await loadNotifications();
    if (!Notifications) return;
    if (!(await Notifications.getPermissionsAsync()).granted) return;
    await Notifications.scheduleNotificationAsync({
      content: { title, body, data: { inspectionId, kind: 'LOCATION_TIMER' }, sound: true },
      trigger: null,
    });
  } catch {
    // A notification that could not be shown is not a reason to undo the timer.
  }
}

type Outcome = 'done' | 'retry' | 'refused';

/** No signal: tried again on the next fix. Anything else the server said no to. */
const outcomeOf = (error: unknown): Outcome => (error instanceof ApiConnectionError ? 'retry' : 'refused');

async function arrive(visit: TimerVisit, fix: TimerFix): Promise<Outcome> {
  const { repositories } = await import('../repositories');
  const place = { latitude: fix.latitude, longitude: fix.longitude };
  try {
    // The same start the button makes: saved on the phone first, and one already started answers with itself.
    await repositories.inspections.start(visit.id, new Date(fix.at).toISOString());
  } catch (error) {
    // Held for when there is signal is started, as it is for the button.
    if (!(error instanceof Error && error.name === 'QueuedOfflineError')) return outcomeOf(error);
    await notify("You've arrived", `The timer has started for ${visit.address}.`, visit.id);
    return 'done';
  }
  // Paused on the way out earlier: running again. Nothing when it was not paused.
  await repositories.inspections.visitClock(visit.id, { kind: 'RESUME', ...place }).catch(() => undefined);
  await repositories.inspections.visitClock(visit.id, { kind: 'START', ...place }).catch(() => undefined);
  await notify("You've arrived", `The timer is running for ${visit.address}.`, visit.id);
  return 'done';
}

async function leave(visit: TimerVisit, fix: TimerFix): Promise<Outcome> {
  const { repositories } = await import('../repositories');
  try {
    await repositories.inspections.visitClock(visit.id, { kind: 'PAUSE', latitude: fix.latitude, longitude: fix.longitude });
  } catch (error) {
    return outcomeOf(error);
  }
  await notify("You've left", `The timer is paused for ${visit.address}. It starts again when you are back.`, visit.id);
  return 'done';
}

let running = false;

/**
 * The fixes of one delivery, read against today's work orders. Called by the
 * shift's recording task; never throws into it.
 */
export async function runLocationTimer(fixes: readonly TimerFix[]): Promise<void> {
  // One at a time: two deliveries read together would both act on one arrival.
  if (running || !fixes.length) return;
  running = true;
  try {
    const stored = visitsSchema.safeParse(await peekApiRecord(VISITS_KEY));
    const today = texasToday();
    const visits = stored.success ? stored.data.filter((visit) => visit.day === today) : [];
    if (!visits.length) return;
    const kept = stateSchema.safeParse(await peekApiRecord(STATE_KEY));
    let state: TimerState = kept.success ? kept.data : {};
    const before = JSON.stringify(state);
    const byId = new Map(visits.map((visit) => [visit.id, visit]));

    for (const fix of [...fixes].sort((a, b) => a.at - b.at)) {
      const step = locationTimerStep(state, visits, fix);
      state = step.state;
      const starts = arrivalToStart(step.events, visits);
      for (const event of step.events) {
        const visit = byId.get(event.visitId);
        if (!visit) continue;
        // Another work order at the same house: there, but its timer is not started with the first one's.
        const outcome: Outcome =
          event.kind === 'LEFT' ? await leave(visit, fix) : event.visitId === starts ? await arrive(visit, fix) : 'refused';
        if (outcome === 'retry') continue;
        state = settled(state, event as TimerEvent);
        if (outcome === 'done') for (const listener of listeners) listener(visit.id);
      }
    }
    if (JSON.stringify(state) !== before) await storeApiRecord(STATE_KEY, stateSchema, state).catch(() => undefined);
  } catch {
    // The recording goes on whatever became of the timer.
  } finally {
    running = false;
  }
}
