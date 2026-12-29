import { Inject, Injectable, Logger } from '@nestjs/common';
import type { CameraRecording, CameraRecordingDay, CameraRecordingKind, CameraRecordingPlay } from '@texasrenters/shared';

import { auditActor, type AuthenticatedUser } from '../../common/auth';
import { businessDate, businessDayBounds, businessDayFromQuery } from '../../common/business-day';
import { ApplicationError } from '../../common/errors';
import { PrismaService } from '../../common/prisma.service';
import { PlixClient, PlixError, type PlixRecording } from './plix.client';
import { plixFor, type PlixConfig } from './plix.config';

/** Recordings show up as they finish and upload: today is read again after a while, an older day after longer. */
const TODAY_KEPT_MS = 5 * 60_000;
const PAST_KEPT_MS = 15 * 60_000;
const DAYS_KEPT = 60;
/** 300 recordings a day is far past what five or six cameras make. */
const PAGES_A_DAY = 3;
/** Plix allows 120 recording calls an hour, playing included. Listing never takes more than half. */
export const LIST_CALLS_AN_HOUR = 60;

const KINDS: Record<string, CameraRecordingKind> = { escalation: 'ESCALATION', report: 'REPORT', livestream: 'LIVE' };

type Listed = Omit<CameraRecording, 'cameraId' | 'cameraName'> & { deviceId: string };
interface DayKept {
  readAt: number;
  read: Promise<{ recordings: Listed[]; more: boolean }>;
}

/**
 * The cameras' recordings (2026-12-30): a day's list, and one opened to play.
 *
 * They stay in Plix. The list is read from it when somebody opens a day, kept
 * for a few minutes, and shared by everybody who has that day open. A video is
 * a link of Plix's that works for a quarter of an hour, asked for as it is
 * played and never stored; nor is what was said in it.
 */
@Injectable()
export class CameraRecordingsService {
  private readonly logger = new Logger(CameraRecordingsService.name);
  private readonly days = new Map<string, DayKept>();
  private listCalls: number[] = [];

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PlixClient) private readonly plix: PlixClient,
  ) {}

  async day(user: AuthenticatedUser, date: string, now = new Date()): Promise<CameraRecordingDay> {
    const { organizationId } = user;
    const config = plixFor(organizationId);
    if (!config || date > businessDate(now)) return { date, recordings: [], more: false };
    const [{ recordings, more }, cameras] = await Promise.all([
      this.listed(config, date, now),
      this.prisma.plixCamera.findMany({ where: { organizationId }, select: { id: true, plixDeviceId: true, name: true } }),
    ]);
    const byDevice = new Map(cameras.map((camera) => [camera.plixDeviceId, camera]));
    return {
      date,
      recordings: recordings.map(({ deviceId, ...recording }) => ({
        ...recording,
        cameraId: byDevice.get(deviceId)?.id ?? null,
        cameraName: byDevice.get(deviceId)?.name ?? 'A camera no longer in Plix',
      })),
      more,
    };
  }

  /** Opens one to watch: written down with who, before the link is handed over. */
  async play(user: AuthenticatedUser, recordingId: string): Promise<CameraRecordingPlay> {
    const { organizationId } = user;
    const config = plixFor(organizationId);
    if (!config) throw new ApplicationError(409, 'PLIX_NOT_CONFIGURED', 'The cameras are not connected yet.');
    const links = await this.plix.recordingLinks(config, recordingId);
    await this.prisma.auditLog.create({
      data: {
        organizationId,
        ...auditActor(user),
        action: 'CAMERA_RECORDING_OPENED',
        entityType: 'PlixRecording',
        entityId: recordingId,
      },
    });
    return { videoUrl: links.videoUrl, transcript: await this.said(links.transcriptUrl) };
  }

  /** A transcript that cannot be read never keeps the video from playing. */
  private async said(url: string | null): Promise<CameraRecordingPlay['transcript']> {
    if (!url) return 'NONE';
    try {
      const lines = await this.plix.transcript(url);
      return lines.length ? lines : 'NONE';
    } catch (error) {
      this.logger.warn({ event: 'plix_transcript_failed', code: error instanceof PlixError ? error.code : 'UNREADABLE' });
      return 'FAILED';
    }
  }

  private listed(config: PlixConfig, date: string, now: Date) {
    const kept = this.days.get(date);
    const keepFor = date === businessDate(now) ? TODAY_KEPT_MS : PAST_KEPT_MS;
    if (kept && now.getTime() - kept.readAt < keepFor) return kept.read;
    // Everybody asking for the same day while it is being read waits for the one reading.
    const read = this.read(config, date, now);
    this.days.set(date, { readAt: now.getTime(), read });
    read.catch(() => {
      // A failure is not kept: the next person asks again.
      if (this.days.get(date)?.read === read) this.days.delete(date);
    });
    for (const day of this.days.keys()) {
      if (this.days.size <= DAYS_KEPT) break;
      if (day !== date) this.days.delete(day);
    }
    return read;
  }

  private async read(config: PlixConfig, date: string, now: Date) {
    const { start, end } = businessDayBounds(businessDayFromQuery(date));
    const to = end < now ? end : now;
    const recordings: Listed[] = [];
    let nextToken: string | null = null;
    for (let page = 0; page < PAGES_A_DAY; page += 1) {
      this.countACall(now);
      const answer: { recordings: PlixRecording[]; nextToken: string | null } = await this.plix.recordings(config, { from: start, to, nextToken });
      recordings.push(...answer.recordings.flatMap(listedFrom));
      nextToken = answer.nextToken;
      if (!nextToken) break;
    }
    return { recordings: recordings.sort((left, right) => left.startedAt.localeCompare(right.startedAt)), more: nextToken !== null };
  }

  /** Somebody stepping through a season of days must not use up the hour for whoever wants to play one. */
  private countACall(now: Date) {
    this.listCalls = this.listCalls.filter((at) => now.getTime() - at < 3_600_000);
    if (this.listCalls.length >= LIST_CALLS_AN_HOUR)
      throw new ApplicationError(503, 'PLIX_BUSY', 'Many days of recordings were opened this hour, and Plix limits how often it may be asked. Try again in a few minutes.');
    this.listCalls.push(now.getTime());
  }
}

/** Left out when Plix gives no start for it: there is nowhere on a day to put it. */
function listedFrom(recording: PlixRecording): Listed[] {
  const { timeRecorded: startedAt } = recording;
  if (!startedAt) return [];
  const byLength = recording.durationMs ? new Date(startedAt.getTime() + recording.durationMs) : null;
  const endedAt = recording.timeEnded && recording.timeEnded > startedAt ? recording.timeEnded : byLength;
  return [
    {
      id: recording.id,
      deviceId: recording.deviceId,
      personName: recording.assignedUserName,
      title: recording.title,
      kind: KINDS[recording.recordingType] ?? 'RECORDING',
      startedAt: startedAt.toISOString(),
      endedAt: endedAt?.toISOString() ?? null,
      plixUrl: recording.viewUrl,
    },
  ];
}
