import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import {
  normaliseMotion,
  rejectLocationFix,
  usableLocationFixes,
  type ReportedTrackingStatus,
  type TechnicianLocationFix,
  type TechnicianPhone,
  type TechnicianTrackingStatus,
} from '@texasrenters/shared';

import type { AuthenticatedUser } from '../common/auth';
import { PrismaService } from '../common/prisma.service';
import { PresenceService } from '../realtime/presence.service';
import { TechnicianEventsGateway } from '../realtime/technician-events.gateway';
import type { TechnicianLocationBatchDto, TechnicianLocationStatusDto } from './technician.dto';
import { TrackingStatusStore } from './tracking-status.store';

/** A fix from an upload that passed `usableLocationFixes`. */
type UsableFix = Pick<
  TechnicianLocationFix,
  'latitude' | 'longitude' | 'recordedAt' | 'accuracyMeters' | 'speedMetersPerSecond'
>;

/** What the sign-in records say about one account's use of the app. */
interface AppSignIn {
  lastUsedAt: string | null;
  everSignedIn: boolean;
}

/** An account the records hold nothing for. */
const NEVER_SIGNED_IN: AppSignIn = { lastUsedAt: null, everSignedIn: false };

/**
 * How long one reading of the sign-in records serves the map.
 *
 * Five minutes. The map asks for the phones once a minute from every console
 * that has it open, and what these records answer -- "Friday", "never" -- does
 * not change by the minute. Somebody who opens the app is on the map by its
 * live connection at once, whatever this still holds.
 */
const SIGN_INS_FRESH_FOR_MS = 5 * 60_000;

/**
 * Where technicians have been, and where they are now.
 *
 * Its own service rather than more of `technician.service.ts`: this is
 * append-only telemetry with a retention question attached, and it shares
 * nothing with the evidence pipeline beyond the technician it belongs to.
 */
@Injectable()
export class TechnicianLocationService {
  private readonly logger = new Logger(TechnicianLocationService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Optional()
    @Inject(TechnicianEventsGateway)
    private readonly events?: TechnicianEventsGateway,
    @Optional()
    @Inject(PresenceService)
    private readonly presence?: PresenceService,
    @Optional()
    @Inject(TrackingStatusStore)
    private readonly tracking?: TrackingStatusStore,
  ) {}

  /**
   * The last reading of the sign-in records, per organization. The reading
   * itself and not its answer, so consoles asking in the same moment share one.
   */
  private readonly signInReadings = new Map<
    string,
    { at: number; accounts: ReadonlySet<string>; said: Promise<ReadonlyMap<string, AppSignIn> | null> }
  >();

  /**
   * Keeps what the phone said about how it is recording: in memory for the
   * positions pushed to the map, and in its one row for after a restart.
   *
   * The row is written at most as often as a phone reports -- when recording
   * starts, when the app comes forward, and every few minutes while it is
   * open. A write that fails is logged and not thrown: the phone has nothing
   * to do about it, and its next report replaces the row anyway.
   */
  async recordTrackingStatus(user: AuthenticatedUser, status: TechnicianLocationStatusDto) {
    const said: TechnicianTrackingStatus = {
      recording: status.recording,
      stoppedBecause: status.stoppedBecause ?? null,
      foregroundPermission: status.foregroundPermission,
      backgroundPermission: status.backgroundPermission,
      servicesEnabled: status.servicesEnabled ?? null,
      platform: status.platform,
      appVersion: status.appVersion ?? null,
      updateId: status.updateId ?? null,
      appState: status.appState ?? null,
      lastFixAt: status.lastFixAt ?? null,
      queuedFixes: status.queuedFixes,
    };
    const reportedAt = this.tracking?.record(user.id, said).reportedAt ?? new Date().toISOString();
    try {
      const kept = { status: { ...said }, reportedAt: new Date(reportedAt) };
      await this.prisma.technicianPhoneStatus.upsert({
        where: {
          organizationId_technicianId: { organizationId: user.organizationId, technicianId: user.id },
        },
        create: { organizationId: user.organizationId, technicianId: user.id, ...kept },
        update: kept,
      });
    } catch (error) {
      this.logger.warn({
        event: 'phone_status_not_kept',
        technicianId: user.id,
        message: error instanceof Error ? error.message : String(error),
      });
    }
    return { reportedAt };
  }

  /**
   * Every technician's phone, whether or not it has ever sent a position.
   *
   * The map's reason for an empty row. `latestPositions` returns only people
   * who have a position, so whether the app is open and what the phone says
   * about recording reached the console for them alone; somebody whose phone
   * never gave a location was "Offline" with the app open in their hand.
   *
   * Two small reads and no provider call: the organization's technicians and
   * their one row each. Every five minutes, two more: those technicians'
   * sign-in records, for the rows that have nothing newer to say.
   */
  async phones(user: AuthenticatedUser): Promise<TechnicianPhone[]> {
    const kept = await this.keptPhones(user.organizationId);
    const people = await this.prisma.userProfile.findMany({
      where: {
        isActive: true,
        memberships: { some: { organizationId: user.organizationId } },
        // Anybody whose phone has reported counts, whatever their role: an
        // administrator who walks an inspection is on the map that day too.
        OR: [
          { memberships: { some: { organizationId: user.organizationId, role: UserRole.INSPECTION_TECHNICIAN } } },
          ...(kept.statuses.size ? [{ id: { in: [...kept.statuses.keys()] } }] : []),
        ],
      },
      select: { id: true, displayName: true, authUserId: true },
      orderBy: { displayName: 'asc' },
    });
    const signIns = await this.signIns(
      user.organizationId,
      people.map((person) => person.authUserId),
    );
    return people.map((person) => {
      const tracking = this.trackingFor(person.id, kept.statuses);
      const live = this.presence?.presenceFor(person.id);
      const connected = live?.isOnline ?? false;
      // Whichever is latest: the connection this process has seen, the
      // phone's last report, and the connection time kept in its row, which
      // is the only one of the three a restart leaves for a phone that
      // connected and never reported.
      const lastSeenAt = latestOf(live?.lastSeenAt, tracking?.reportedAt, kept.seen.get(person.id));
      const signIn =
        signIns && person.authUserId ? (signIns.get(person.authUserId) ?? NEVER_SIGNED_IN) : null;
      return {
        technicianId: person.id,
        displayName: person.displayName,
        app: {
          connected,
          lastSeenAt,
          // Left out when the records could not be read, so the console says
          // nothing rather than "never".
          ...(signIn
            ? {
                lastUsedAt: signIn.lastUsedAt,
                // A phone that has said anything at all has signed in,
                // whatever the record of it says.
                everSignedIn:
                  signIn.everSignedIn || connected || lastSeenAt !== null || tracking !== null,
              }
            : {}),
        },
        tracking,
      };
    });
  }

  /**
   * What the sign-in records say about each of these accounts' phones
   * (2026-12-09).
   *
   * The map's rows said when an app was last open only from 2026-12-08, when
   * that began to be kept. The sign-in records go back as far as each account:
   * a phone renews its sign-in while the app runs, so the newest renewal is the
   * last time that phone was in touch, and an account with no sign-in and no
   * session has never been used at all. Both were already here, and the office
   * had to be told them from a database read.
   *
   * A console session is not the app, so it counts towards having signed in
   * and never towards when the phone was last in touch. (A console session
   * from before the two were told apart reads as a phone's: nothing on the
   * row says which it was.)
   *
   * Null when there is nobody to ask about, and when the read fails -- logged,
   * never thrown: the map is not worth losing for this. A reading that failed
   * is not kept, so the next ask reads again.
   */
  private signIns(
    organizationId: string,
    authUserIds: (string | null | undefined)[],
  ): Promise<ReadonlyMap<string, AppSignIn> | null> {
    const accounts = [...new Set(authUserIds.filter((id): id is string => Boolean(id)))];
    if (!accounts.length) return Promise.resolve(null);

    const now = Date.now();
    const reading = this.signInReadings.get(organizationId);
    if (
      reading &&
      now - reading.at < SIGN_INS_FRESH_FOR_MS &&
      accounts.every((id) => reading.accounts.has(id))
    )
      return reading.said;

    const said: Promise<ReadonlyMap<string, AppSignIn> | null> = this.readSignIns(accounts).catch(
      (error: unknown) => {
        this.logger.warn({
          event: 'app_sign_ins_not_read',
          message: error instanceof Error ? error.message : String(error),
        });
        if (this.signInReadings.get(organizationId)?.said === said)
          this.signInReadings.delete(organizationId);
        return null;
      },
    );
    this.signInReadings.set(organizationId, { at: now, accounts: new Set(accounts), said });
    return said;
  }

  /** Two reads: each account's first sign-in, and its newest session of each kind. */
  private async readSignIns(accounts: string[]): Promise<ReadonlyMap<string, AppSignIn>> {
    const credentials = await this.prisma.authCredential.findMany({
      where: { authUserId: { in: accounts } },
      select: { authUserId: true, lastSignInAt: true },
    });
    const sessions = await this.prisma.authRefreshToken.groupBy({
      by: ['authUserId', 'fromConsole'],
      where: { authUserId: { in: accounts } },
      _max: { createdAt: true },
    });

    const said = new Map<string, AppSignIn>();
    for (const credential of credentials)
      said.set(credential.authUserId, {
        lastUsedAt: null,
        everSignedIn: credential.lastSignInAt !== null,
      });
    for (const session of sessions) {
      const before = said.get(session.authUserId) ?? NEVER_SIGNED_IN;
      said.set(session.authUserId, {
        everSignedIn: true,
        lastUsedAt: session.fromConsole
          ? before.lastUsedAt
          : latestOf(before.lastUsedAt, session._max.createdAt?.toISOString()),
      });
    }
    return said;
  }

  /** The newer of what the phone said since the API started and what its row holds. */
  private trackingFor(
    technicianId: string,
    kept: ReadonlyMap<string, ReportedTrackingStatus>,
  ): ReportedTrackingStatus | null {
    const now = this.tracking?.get(technicianId) ?? null;
    const before = kept.get(technicianId) ?? null;
    if (!now || !before) return now ?? before;
    return Date.parse(before.reportedAt) > Date.parse(now.reportedAt) ? before : now;
  }

  /**
   * Each phone's kept row, by technician: its last report, and when its app
   * last held a connection. One read for both. Empty when the read fails: the
   * map then says what it said before there was a row, rather than nothing.
   */
  private async keptPhones(organizationId: string): Promise<KeptPhones> {
    try {
      const rows = await this.prisma.technicianPhoneStatus.findMany({
        where: { organizationId },
        select: { technicianId: true, status: true, reportedAt: true, appSeenAt: true },
      });
      const statuses = new Map<string, ReportedTrackingStatus>();
      const seen = new Map<string, string>();
      for (const row of rows) {
        if (row.appSeenAt) seen.set(row.technicianId, row.appSeenAt.toISOString());
        // A row made by a connection alone holds no report. One that does was
        // written by this service from a validated report; anything else in the column is not one.
        const status = row.status as unknown as Partial<TechnicianTrackingStatus> | null;
        if (!row.reportedAt || !status || typeof status !== 'object' || typeof status.recording !== 'string') continue;
        statuses.set(row.technicianId, {
          ...(status as TechnicianTrackingStatus),
          reportedAt: row.reportedAt.toISOString(),
        });
      }
      return { statuses, seen };
    } catch (error) {
      this.logger.warn({
        event: 'phone_statuses_not_read',
        message: error instanceof Error ? error.message : String(error),
      });
      return { statuses: new Map(), seen: new Map() };
    }
  }

  /**
   * Stores a batch of fixes and says what it did with them.
   *
   * The count of what was dropped is returned rather than swallowed. A batch
   * that silently loses half its points looks exactly like a technician
   * standing still, and that is the failure this feature is most likely to
   * have — so the device is told, and so is the log.
   */
  async record(user: AuthenticatedUser, batch: TechnicianLocationBatchDto) {
    const usable = usableLocationFixes(batch.fixes);
    const rejected = batch.fixes.length - usable.length;

    // Fixes taken outside office hours are refused by rule, not by fault: a
    // phone on an older build sends them all weekend, every few seconds, and a
    // warning for each would bury the ones that mean something is broken.
    const faulty = batch.fixes.find((fix) => {
      const reason = rejectLocationFix(fix);
      return reason !== null && reason !== 'OUTSIDE_OFFICE_HOURS';
    });
    if (faulty)
      this.logger.warn({
        event: 'location_fixes_rejected',
        technicianId: user.id,
        rejected,
        // First reason only: a batch usually fails for one cause, and logging
        // two hundred identical strings buries the rest of the log.
        reason: rejectLocationFix(faulty),
      });

    if (usable.length)
      await this.prisma.technicianLocationPing.createMany({
        /**
         * What makes a retried upload harmless.
         *
         * A batch whose response was lost is sent again by the queue, and
         * until now that wrote every fix a second time: production holds
         * positions stored twice, and one stored three times, each from a
         * separate upload with identical coordinates. The device has always
         * carried an id for exactly this; the server simply never took it.
         *
         * Rows from a handset that sends no id keep a null one, and Postgres
         * treats NULLs as distinct, so those are unaffected in both
         * directions -- they are neither deduplicated nor refused.
         */
        skipDuplicates: true,
        data: usable.map((fix) => ({
          deviceFixId: fix.deviceFixId ?? null,
          organizationId: user.organizationId,
          technicianId: user.id,
          latitude: fix.latitude,
          longitude: fix.longitude,
          accuracyMeters: fix.accuracyMeters ?? null,
          batteryPercent: fix.batteryPercent ?? null,
          // Normalised again here, not only on the handset. A queue survives an
          // app update, so a batch arriving today can hold points written by a
          // build that predates `normaliseMotion` and still carries the
          // platforms' `-1` for "no course".
          ...normaliseMotion(fix),
          recordedAt: new Date(fix.recordedAt),
        })),
      });

    if (usable.length) await this.publishLatest(user, usable);

    return { accepted: usable.length, rejected };
  }

  /**
   * Push the newest position to the console.
   *
   * **Only the newest fix of the batch.** A handset back from a dead zone
   * flushes everything it queued — up to `MAX_LOCATION_BATCH` points — and all
   * but the last are history the moment they arrive. Emitting each would fire
   * two hundred events to move one marker to the place the last one already
   * describes.
   *
   * Re-read rather than assembled from the batch, so the socket carries exactly
   * the shape `latestPositions` returns over HTTP. The console then drops it
   * into the cache it already holds instead of reconciling two nearly identical
   * payloads — and there is no second definition of a position to drift.
   *
   * Never throws. A position that fails to broadcast is replaced seconds later
   * by the next one, and losing one is not a reason to fail the handset's
   * upload — which would make it retry the whole batch it just delivered.
   *
   * **With every fix of the batch beside it** (`fixes`, 2026-12-10): one
   * event still, so the marker moves once, but the map draws the driven line
   * on to the marker through each of them. With the newest alone that line was
   * one straight stretch from where the trail last ended -- 1.2 km of it at
   * highway speed on production, across a park where the road curved. A few
   * fixes a batch while driving; a flush from a dead zone is at most
   * `MAX_LOCATION_BATCH`, the same rows the trail will serve a minute later.
   */
  private async publishLatest(user: AuthenticatedUser, batch: readonly UsableFix[]) {
    if (!this.events) return;
    try {
      const newest = await this.prisma.technicianLocationPing.findFirst({
        where: { organizationId: user.organizationId, technicianId: user.id },
        orderBy: { recordedAt: 'desc' },
        select: {
          id: true,
          technicianId: true,
          latitude: true,
          longitude: true,
          accuracyMeters: true,
          batteryPercent: true,
          headingDegrees: true,
          speedMetersPerSecond: true,
          recordedAt: true,
          technician: { select: { id: true, displayName: true } },
        },
      });
      if (!newest) return;

      this.events.publishTechnicianPosition(user.organizationId, {
        ...newest,
        latitude: newest.latitude.toNumber(),
        longitude: newest.longitude.toNumber(),
        recordedAt: newest.recordedAt.toISOString(),
        tracking: this.tracking?.get(user.id) ?? null,
        fixes: batch
          .map((fix) => ({
            latitude: fix.latitude,
            longitude: fix.longitude,
            recordedAt: new Date(fix.recordedAt).toISOString(),
            accuracyMeters: fix.accuracyMeters ?? null,
            speedMetersPerSecond: normaliseMotion(fix).speedMetersPerSecond,
          }))
          .sort((left, right) => Date.parse(left.recordedAt) - Date.parse(right.recordedAt)),
      });
    } catch (error) {
      this.logger.warn({
        event: 'location_broadcast_failed',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * The most recent fix for each technician who has sent one.
   *
   * Two queries rather than one: Postgres could answer this with `DISTINCT ON`,
   * but a raw query here would sit outside the Prisma tenant scoping every
   * other read in this codebase goes through, and the saving is nothing at the
   * size of a technician roster.
   *
   * The age of each fix is left to the caller to judge. A position from six
   * hours ago is not a lie, but drawing it the same as one from a minute ago
   * would be — so the timestamp travels with it and the map decides.
   */
  async latestPositions(user: AuthenticatedUser) {
    const newest = await this.prisma.technicianLocationPing.groupBy({
      by: ['technicianId'],
      where: { organizationId: user.organizationId },
      _max: { recordedAt: true },
    });
    if (!newest.length) return [];
    // What each phone last said, kept across restarts: without it a position
    // came back with no word about its phone until that phone reported again.
    const kept = await this.keptPhones(user.organizationId);

    const rows = await this.prisma.technicianLocationPing.findMany({
      where: {
        organizationId: user.organizationId,
        OR: newest
          .filter((row) => row._max.recordedAt)
          .map((row) => ({
            technicianId: row.technicianId,
            recordedAt: row._max.recordedAt as Date,
          })),
      },
      select: {
        id: true,
        technicianId: true,
        latitude: true,
        longitude: true,
        accuracyMeters: true,
        batteryPercent: true,
        headingDegrees: true,
        speedMetersPerSecond: true,
        recordedAt: true,
        technician: { select: { id: true, displayName: true } },
      },
      orderBy: { recordedAt: 'desc' },
    });

    /**
     * One row per technician, whatever the database returned.
     *
     * The query above asks for the rows matching `(technicianId, newest
     * recordedAt)`, and **that pair is not unique**. Handsets here produce two
     * fixes bearing the identical millisecond in roughly two per cent of
     * reports -- genuinely different readings, twenty metres and a few metres
     * of accuracy apart, arriving in the same batch. When the tie lands on a
     * technician's most recent fix, both rows come back and the map draws two
     * markers, each with its own accuracy ring, for one person.
     *
     * Reported from the console as "the technician marker duplicates".
     *
     * The tie is broken on **accuracy**: if two fixes claim the same instant,
     * the more precise one is the better answer about where somebody is. The
     * id is a final tie-break so the choice is stable between requests rather
     * than flickering between two positions on every poll.
     */
    const newestPerTechnician = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      const held = newestPerTechnician.get(row.technicianId);
      if (!held) {
        newestPerTechnician.set(row.technicianId, row);
        continue;
      }
      // `rows` is already ordered newest first, so anything reaching here ties
      // on `recordedAt` with what is held.
      const better =
        (row.accuracyMeters ?? Number.POSITIVE_INFINITY) <
          (held.accuracyMeters ?? Number.POSITIVE_INFINITY) ||
        ((row.accuracyMeters ?? Number.POSITIVE_INFINITY) ===
          (held.accuracyMeters ?? Number.POSITIVE_INFINITY) &&
          row.id < held.id);
      if (better) newestPerTechnician.set(row.technicianId, row);
    }

    // Numbers, not Prisma `Decimal`s. A Decimal serialises to a *string*
    // through JSON, so the map would receive "-97.7431" and either plot
    // nothing or silently coerce it somewhere far away. Converting at the
    // edge keeps that out of every consumer.
    //
    // With whether each app is open: the live connection is the same one the
    // technician directory reads, and it keeps someone working with a stalled
    // location from reading as offline.
    return [...newestPerTechnician.values()].map((row) => {
      const presence = this.presence?.presenceFor(row.technicianId);
      const tracking = this.trackingFor(row.technicianId, kept.statuses);
      return {
        ...row,
        latitude: row.latitude.toNumber(),
        longitude: row.longitude.toNumber(),
        recordedAt: row.recordedAt.toISOString(),
        app: presence
          ? {
              connected: presence.isOnline,
              lastSeenAt: latestOf(presence.lastSeenAt, tracking?.reportedAt, kept.seen.get(row.technicianId)),
            }
          : null,
        tracking,
      };
    });
  }
}

/** What the one row a technician holds, read once for everybody in the organization. */
interface KeptPhones {
  /** Each phone's last report, with when the API received it. */
  statuses: Map<string, ReportedTrackingStatus>;
  /** When each technician's app last opened or closed its live connection. */
  seen: Map<string, string>;
}

/** The latest of the times there are, or null when there is none. */
function latestOf(...times: (string | null | undefined)[]): string | null {
  let latest: string | null = null;
  for (const time of times) {
    if (!time) continue;
    if (!latest || Date.parse(time) > Date.parse(latest)) latest = time;
  }
  return latest;
}
