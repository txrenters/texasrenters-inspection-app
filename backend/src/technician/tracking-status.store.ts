import { Injectable } from '@nestjs/common';
import type { ReportedTrackingStatus, TechnicianTrackingStatus } from '@texasrenters/shared';

/**
 * How each technician's phone last said it was recording location.
 *
 * In memory, for the positions pushed to the map many times a minute. It
 * describes the phone as it is now, and the phone repeats it every few minutes
 * while the app is open and whenever the app comes back to the foreground.
 *
 * Not the only copy since 2026-12-08: `TechnicianLocationService` also keeps
 * the last report in one row a technician (`TechnicianPhoneStatus`). "A
 * restart forgets it only until the next report" was written of a phone with
 * its app open; on a day nobody opened one there was no next report, and after
 * seven releases the map could say nothing about any phone. The row is the
 * last report alone, replaced each time, so there is still no history of
 * permission settings for nobody to read.
 *
 * Keyed by technician. The ids are the users' own UUIDs, and every read goes
 * through positions already scoped to the reader's organization.
 */
@Injectable()
export class TrackingStatusStore {
  private readonly statuses = new Map<string, ReportedTrackingStatus>();

  record(
    technicianId: string,
    status: TechnicianTrackingStatus,
    now = new Date(),
  ): ReportedTrackingStatus {
    const reported: ReportedTrackingStatus = { ...status, reportedAt: now.toISOString() };
    this.statuses.set(technicianId, reported);
    return reported;
  }

  get(technicianId: string): ReportedTrackingStatus | null {
    return this.statuses.get(technicianId) ?? null;
  }
}
