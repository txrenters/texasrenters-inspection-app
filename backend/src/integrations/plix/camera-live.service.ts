import { Inject, Injectable, Logger } from '@nestjs/common';
import type { PlixCamera, PlixLiveView } from '@prisma/client';
import { cameraHeardRecently, type CameraKeepInput, type CameraLiveUse, type CameraLiveView, type CameraPlaybackInput } from '@texasrenters/shared';

import { auditActor, type AuthenticatedUser } from '../../common/auth';
import { businessDate, businessDayBounds, businessDayFromQuery } from '../../common/business-day';
import { ApplicationError } from '../../common/errors';
import { PrismaService } from '../../common/prisma.service';
import { PlixClient, PlixError, type PlixLiveSession } from './plix.client';
import { getPlixConfig, plixFor, type PlixConfig } from './plix.config';

/** Plix lets a session go a minute and a half after the last word from it. */
const PLIX_LETS_GO_MS = 90_000;
/** A page says it is still there every half minute; past this one has gone away without saying so. */
const ABANDONED_AFTER_MS = 75_000;
/** The answer to "still watching?" may arrive a moment after time was called. */
const LATE_ANSWER_MS = 10_000;
/** While the camera has not started sending, the page asks again sooner. */
const WAITING_FOR_CAMERA_SECONDS = 5;

const OVER = (message = 'The live view has stopped.') => new ApplicationError(410, 'LIVE_VIEW_OVER', message);

/**
 * Watching a camera live (2026-12-30).
 *
 * Plix counts live view against the account by the second, so it is bounded
 * here, on the server, whatever a page does: minutes a day for the whole
 * office, minutes a view unless somebody says they are still watching, one view
 * a person, and a view whose page has gone is stopped within two minutes. A
 * view costs one call to start, one to stop, and two a minute.
 *
 * Only a camera on shift can be watched. Off shift it is in somebody's home.
 */
@Injectable()
export class CameraLiveService {
  private readonly logger = new Logger(CameraLiveService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PlixClient) private readonly plix: PlixClient,
  ) {}

  /** What was watched on one Texas day, by everybody. */
  async usedOn(organizationId: string, date: string, now = new Date()): Promise<CameraLiveUse> {
    const { start, end } = businessDayBounds(businessDayFromQuery(date));
    const views = await this.prisma.plixLiveView.findMany({
      where: { organizationId, startedAt: { gte: start, lt: end } },
      select: { userId: true, startedAt: true, lastKeptAt: true, endedAt: true },
    });
    const config = plixFor(organizationId);
    return {
      usedSeconds: views.reduce((sum, view) => sum + watchedSeconds(view, now), 0),
      views: views.length,
      people: new Set(views.map((view) => view.userId)).size,
      dailyMinutes: config?.liveDailyMinutes ?? 0,
      viewMinutes: config?.liveViewMinutes ?? 0,
    };
  }

  async start(user: AuthenticatedUser, cameraId: string, now = new Date()): Promise<CameraLiveView> {
    const { organizationId } = user;
    const config = plixFor(organizationId);
    if (!config) throw new ApplicationError(409, 'PLIX_NOT_CONFIGURED', 'The cameras are not connected yet.');
    const camera = await this.prisma.plixCamera.findFirst({ where: { id: cameraId, organizationId } });
    if (!camera) throw new ApplicationError(404, 'CAMERA_NOT_FOUND', 'This camera is not in the console.');
    if (!canBeWatched(camera, now))
      throw new ApplicationError(409, 'CAMERA_NOT_ON_SHIFT', 'Only a camera that is on shift can be watched.');
    await this.withinTheDay(config, now);
    // One view a person: opening another closes the one before it, in whatever tab it was left.
    const others = await this.prisma.plixLiveView.findMany({ where: { organizationId, userId: user.id, endedAt: null } });
    for (const other of others) await this.end(config, other, now);

    const session = await this.plix.startLive(config, camera.plixDeviceId);
    try {
      const view = await this.prisma.$transaction(async (tx) => {
        const made = await tx.plixLiveView.create({
          data: { organizationId, cameraId: camera.id, userId: user.id, plixSessionId: session.sessionId, startedAt: now, lastKeptAt: now, confirmedAt: now },
        });
        await tx.auditLog.create({
          data: {
            organizationId,
            ...auditActor(user),
            action: 'CAMERA_LIVE_VIEW_STARTED',
            entityType: 'PlixCamera',
            entityId: camera.id,
            metadata: { viewId: made.id, camera: camera.name, personName: camera.personName },
          },
        });
        return made;
      });
      return liveView(view, session, config, now);
    } catch (error) {
      // Never a view running at Plix that nobody's name is on.
      await this.stopAtPlix(config, session.sessionId);
      throw error;
    }
  }

  /** The page saying it is still there. Time is called here, not on the page. */
  async keep(user: AuthenticatedUser, viewId: string, input: CameraKeepInput, now = new Date()): Promise<CameraLiveView> {
    const config = plixFor(user.organizationId);
    const view = await this.mine(user, viewId);
    if (!config || !view || view.endedAt) throw OVER();
    const stops = endsAt(view, config).getTime();
    if (now.getTime() > stops + (input.stillWatching ? LATE_ANSWER_MS : 0)) {
      await this.end(config, view, now, input.playback);
      throw OVER('The live view stopped because nobody said they were still watching.');
    }
    const camera = await this.prisma.plixCamera.findFirst({ where: { id: view.cameraId, organizationId: user.organizationId } });
    if (!camera || !camera.shiftActive) {
      await this.end(config, view, now, input.playback);
      throw OVER('The shift ended, so the live view stopped.');
    }
    try {
      await this.withinTheDay(config, now);
    } catch (error) {
      await this.end(config, view, now, input.playback);
      throw error;
    }

    let session: PlixLiveSession;
    try {
      session = await this.plix.keepLive(config, view.plixSessionId, input.playback);
    } catch (error) {
      if (error instanceof PlixError && ['LIVE_VIEW_OVER', 'PLIX_LIVE_USED_UP', 'PLIX_LIVE_OFF', 'PLIX_NOT_FOUND'].includes(error.code))
        await this.end(config, view, now);
      throw error;
    }
    const kept = { lastKeptAt: now, ...(input.stillWatching ? { confirmedAt: now } : {}) };
    await this.prisma.plixLiveView.updateMany({ where: { id: view.id, endedAt: null }, data: kept });
    return liveView({ ...view, ...kept }, session, config, now);
  }

  /** Stopping one that has already stopped is not a mistake. */
  async stop(user: AuthenticatedUser, viewId: string, playback?: CameraPlaybackInput, now = new Date()): Promise<{ stopped: true }> {
    const config = plixFor(user.organizationId);
    const view = await this.mine(user, viewId);
    if (config && view && !view.endedAt) await this.end(config, view, now, playback);
    return { stopped: true };
  }

  /** Views whose page went away without a word: a closed laptop, a lost connection. */
  async stopAbandoned(now = new Date()): Promise<number> {
    const config = getPlixConfig();
    if (!config) return 0;
    const abandoned = await this.prisma.plixLiveView.findMany({
      where: { organizationId: config.organizationId, endedAt: null, lastKeptAt: { lt: new Date(now.getTime() - ABANDONED_AFTER_MS) } },
    });
    for (const view of abandoned) await this.end(config, view, now);
    return abandoned.length;
  }

  private mine(user: AuthenticatedUser, viewId: string) {
    return this.prisma.plixLiveView.findFirst({ where: { id: viewId, organizationId: user.organizationId, userId: user.id } });
  }

  private async withinTheDay(config: PlixConfig, now: Date) {
    const { usedSeconds } = await this.usedOn(config.organizationId, businessDate(now), now);
    if (usedSeconds >= config.liveDailyMinutes * 60)
      throw new ApplicationError(
        409,
        'LIVE_VIEW_USED_UP',
        `All ${config.liveDailyMinutes} minutes of live view are used for today. It opens again at midnight, Texas time.`,
      );
  }

  /** Ended here whatever Plix says: it lets go of the session itself if it did not hear. */
  private async end(config: PlixConfig, view: PlixLiveView, now: Date, playback?: CameraPlaybackInput) {
    await this.stopAtPlix(config, view.plixSessionId, playback);
    const endedAt = new Date(Math.min(now.getTime(), view.lastKeptAt.getTime() + PLIX_LETS_GO_MS));
    await this.prisma.$transaction(async (tx) => {
      // Two can find it over at once; only one of them writes that down.
      const ended = await tx.plixLiveView.updateMany({ where: { id: view.id, endedAt: null }, data: { endedAt } });
      if (ended.count !== 1) return;
      await tx.auditLog.create({
        data: {
          organizationId: view.organizationId,
          actorUserId: view.userId,
          action: 'CAMERA_LIVE_VIEW_ENDED',
          entityType: 'PlixCamera',
          entityId: view.cameraId,
          metadata: { viewId: view.id, watchedSeconds: Math.round((endedAt.getTime() - view.startedAt.getTime()) / 1_000) },
        },
      });
    });
  }

  private async stopAtPlix(config: PlixConfig, sessionId: string, playback?: CameraPlaybackInput) {
    try {
      await this.plix.stopLive(config, sessionId, playback);
    } catch (error) {
      this.logger.warn({ event: 'plix_live_stop_failed', code: error instanceof PlixError ? error.code : 'UNKNOWN' });
    }
  }
}

const canBeWatched = (camera: Pick<PlixCamera, 'shiftActive' | 'lastSeenAt'>, now: Date) => camera.shiftActive && cameraHeardRecently(camera.lastSeenAt, now);

const endsAt = (view: Pick<PlixLiveView, 'confirmedAt'>, config: PlixConfig) => new Date(view.confirmedAt.getTime() + config.liveViewMinutes * 60_000);

/** An open view counts to now, or to when Plix will have let it go. */
const watchedSeconds = (view: { startedAt: Date; lastKeptAt: Date; endedAt: Date | null }, now: Date) =>
  Math.max(0, (view.endedAt?.getTime() ?? Math.min(now.getTime(), view.lastKeptAt.getTime() + PLIX_LETS_GO_MS)) - view.startedAt.getTime()) / 1_000;

const liveView = (view: Pick<PlixLiveView, 'id' | 'confirmedAt'>, session: PlixLiveSession, config: PlixConfig, now: Date): CameraLiveView => ({
  viewId: view.id,
  streamUrl: session.streamUrl,
  keepEverySeconds: session.streamUrl ? session.keepaliveIntervalSeconds : WAITING_FOR_CAMERA_SECONDS,
  endsAt: endsAt(view, config).toISOString(),
  endsInSeconds: Math.max(0, Math.round((endsAt(view, config).getTime() - now.getTime()) / 1_000)),
});
