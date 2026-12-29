import { Inject, Injectable } from '@nestjs/common';
import type { PlixCamera, PlixReading, PlixShift } from '@prisma/client';
import {
  cameraHeardRecently,
  technicianLike,
  type CameraCommand,
  type CameraCommandResult,
  type CameraConnection,
  type CameraHours,
  type CameraMatchInput,
  type CameraMatching,
  type CameraShift,
  type CamerasDay,
  type ConsoleCamera,
} from '@texasrenters/shared';

import { auditActor, type AuthenticatedUser } from '../../common/auth';
import { businessDate, businessDayBounds, businessDayFromQuery, businessWeekOf } from '../../common/business-day';
import { ApplicationError } from '../../common/errors';
import { PrismaService } from '../../common/prisma.service';
import { CameraLiveService } from './camera-live.service';
import { PlixClient } from './plix.client';
import { plixFor, type PlixConfig } from './plix.config';
import { holderKeyOf, techniciansOf } from './plix-reader.service';

/** A minute or two missed is not worth a warning; more is Plix not answering. */
const FAILING_AFTER_MS = 3 * 60 * 1000;
/** A camera Plix stopped listing this long before the last read is no longer the office's. */
const GONE_AFTER_MS = 60 * 60 * 1000;
/** How far back an unmatched person's shifts still make them worth asking about. */
const ASK_ABOUT_DAYS = 31;

/** Failures the office can do something about, said at once; the rest are "has not answered". */
const PROBLEMS: Record<string, string> = {
  PLIX_KEY_REFUSED: 'Plix refused the key on the server. A new key has to be made in Plix.',
  PLIX_NOT_ALLOWED: 'The Plix key may not read the cameras. Permissions are given to the key in Plix.',
};

export const NO_CAMERAS = () => new ApplicationError(409, 'PLIX_NOT_CONFIGURED', 'The cameras are not connected yet.');
export const NO_SUCH_CAMERA = () => new ApplicationError(404, 'CAMERA_NOT_FOUND', 'This camera is not in the console.');

type Held = Pick<PlixShift, 'id' | 'cameraId' | 'personId' | 'personName' | 'startedAt' | 'startedAfter' | 'lastOnAt' | 'endedAt'> & {
  camera: { name: string };
};
type Matches = Map<string, { id: string; name: string }>;

/**
 * The office's cameras as the console shows them (2026-12-30), from what the
 * server has already read: opening a page, or leaving it open, asks Plix
 * nothing.
 */
@Injectable()
export class CamerasService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PlixClient) private readonly plix: PlixClient,
    @Inject(CameraLiveService) private readonly live: CameraLiveService,
  ) {}

  async day(user: AuthenticatedUser, date: string, now = new Date()): Promise<CamerasDay> {
    const { organizationId } = user;
    const { start, end } = businessDayBounds(businessDayFromQuery(date));
    const isToday = date === businessDate(now);
    const [since, reading, cameras, shifts, matches, live] = await Promise.all([
      this.since(organizationId),
      this.prisma.plixReading.findUnique({ where: { organizationId } }),
      this.listed(organizationId),
      this.prisma.plixShift.findMany({
        // One still open from the evening before is today's too: the camera is on.
        where: { organizationId, OR: [{ startedAt: { gte: start, lt: end } }, ...(isToday ? [{ endedAt: null }] : [])] },
        include: { camera: { select: { name: true } } },
        orderBy: { startedAt: 'asc' },
      }),
      this.matches(organizationId),
      this.live.usedOn(organizationId, date, now),
    ]);
    const connection = connectionOf(plixFor(organizationId), reading, now);
    const asOf = connection.state === 'FAILING' && reading?.lastReadAt ? reading.lastReadAt : now;
    const open = new Set(shifts.filter((shift) => !shift.endedAt).map((shift) => shift.cameraId));
    return {
      date,
      asOf: asOf.toISOString(),
      since,
      connection,
      cameras: cameras.map((camera) => consoleCamera(camera, open.has(camera.id), matches, asOf)),
      shifts: shifts.map((shift) => shiftOf(shift, matches)),
      live,
    };
  }

  /** The cameras' side of the timesheet, for a day or the Sunday to Saturday it is in. */
  async hours(user: AuthenticatedUser, date: string, span: 'day' | 'week'): Promise<CameraHours> {
    const { organizationId } = user;
    const days = span === 'week' ? businessWeekOf(date) : [date];
    const { start } = businessDayBounds(businessDayFromQuery(days[0]));
    const { end } = businessDayBounds(businessDayFromQuery(days[days.length - 1]));
    const [since, shifts, matches] = await Promise.all([
      this.since(organizationId),
      this.prisma.plixShift.findMany({
        where: { organizationId, startedAt: { gte: start, lt: end } },
        include: { camera: { select: { name: true } } },
        orderBy: { startedAt: 'asc' },
      }),
      this.matches(organizationId),
    ]);
    return {
      since,
      matchedTechnicianIds: [...new Set([...matches.values()].map((technician) => technician.id))],
      shifts: shifts.map((shift) => ({ ...shiftOf(shift, matches), date: businessDate(shift.startedAt) })),
    };
  }

  /** Whoever Plix names that nobody has said is which technician, and the technicians they may be. */
  async matching(user: AuthenticatedUser, now = new Date()): Promise<CameraMatching> {
    const { organizationId } = user;
    const [cameras, worn, matches, technicians] = await Promise.all([
      this.listed(organizationId),
      this.prisma.plixShift.findMany({
        where: { organizationId, startedAt: { gte: new Date(now.getTime() - ASK_ABOUT_DAYS * 86_400_000) } },
        distinct: ['cameraId', 'personId'],
        orderBy: { startedAt: 'desc' },
        select: { cameraId: true, personId: true, personName: true, camera: { select: { name: true } } },
      }),
      this.matches(organizationId),
      techniciansOf(this.prisma, organizationId),
    ]);
    const toMatch: CameraMatching['toMatch'] = [];
    const asked = new Set<string>();
    const ask = (holderKey: string, cameraName: string, personName: string | null) => {
      if (matches.has(holderKey) || asked.has(holderKey)) return;
      asked.add(holderKey);
      toMatch.push({ holderKey, cameraName, personName, suggestedTechnicianId: technicianLike(personName, technicians)?.id ?? null });
    };
    // Who holds one now, then who wore one lately. A camera in a drawer, held by nobody and never worn, is not a question.
    for (const camera of cameras) if (camera.personId) ask(holderKeyOf({ personId: camera.personId, cameraId: camera.id }), camera.name, camera.personName);
    for (const shift of worn) ask(holderKeyOf(shift), shift.camera.name, shift.personName);
    return { toMatch, technicians };
  }

  async match(user: AuthenticatedUser, input: CameraMatchInput): Promise<CameraMatching> {
    const { organizationId } = user;
    const [kind, id] = [input.holderKey.slice(0, input.holderKey.indexOf(':')), input.holderKey.slice(input.holderKey.indexOf(':') + 1)];
    const known =
      kind === 'person'
        ? (await this.prisma.plixCamera.findFirst({ where: { organizationId, personId: id }, select: { id: true } })) ??
          (await this.prisma.plixShift.findFirst({ where: { organizationId, personId: id }, select: { id: true } }))
        : await this.prisma.plixCamera.findFirst({ where: { organizationId, id }, select: { id: true } });
    if (!known) throw NO_SUCH_CAMERA();
    const technicians = await techniciansOf(this.prisma, organizationId);
    if (!technicians.some((technician) => technician.id === input.technicianId))
      throw new ApplicationError(422, 'TECHNICIAN_NOT_FOUND', 'Choose one of the working technicians.');
    const who = { technicianId: input.technicianId, matchedById: auditActor(user).actorUserId };
    await this.prisma.$transaction([
      this.prisma.plixTechnicianMatch.upsert({
        where: { organizationId_holderKey: { organizationId, holderKey: input.holderKey } },
        create: { organizationId, holderKey: input.holderKey, ...who },
        update: who,
      }),
      this.prisma.auditLog.create({
        data: {
          organizationId,
          ...auditActor(user),
          action: 'CAMERA_MATCHED',
          entityType: 'PlixTechnicianMatch',
          entityId: input.holderKey,
          metadata: { technicianId: input.technicianId },
        },
      }),
    ]);
    return this.matching(user);
  }

  /**
   * Asks a camera to start or stop its shift or its recording. In the audit log
   * before it is sent, so a command is never sent without a name on it. The
   * page shows the change when the camera reports it, not when it is asked.
   */
  async command(user: AuthenticatedUser, cameraId: string, command: CameraCommand, now = new Date()): Promise<CameraCommandResult> {
    const { organizationId } = user;
    const config = plixFor(organizationId);
    if (!config) throw NO_CAMERAS();
    const camera = await this.prisma.plixCamera.findFirst({ where: { id: cameraId, organizationId } });
    if (!camera) throw NO_SUCH_CAMERA();
    await this.prisma.auditLog.create({
      data: {
        organizationId,
        ...auditActor(user),
        action: 'CAMERA_COMMAND_ASKED',
        entityType: 'PlixCamera',
        entityId: camera.id,
        metadata: { command, camera: camera.name, personName: camera.personName },
      },
    });
    await this.plix.command(config, command, camera.plixDeviceId);
    return { cameraId: camera.id, command, requestedAt: now.toISOString() };
  }

  /** The first day the server read the cameras: Plix keeps no shifts from before it. */
  private async since(organizationId: string): Promise<string | null> {
    const first = await this.prisma.plixCamera.findFirst({ where: { organizationId }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } });
    return first ? businessDate(first.createdAt) : null;
  }

  /** The cameras in Plix as of the last read that worked, by name. */
  private async listed(organizationId: string): Promise<PlixCamera[]> {
    const cameras = await this.prisma.plixCamera.findMany({ where: { organizationId }, orderBy: { name: 'asc' } });
    const latest = Math.max(0, ...cameras.map((camera) => camera.readAt.getTime()));
    return cameras.filter((camera) => latest - camera.readAt.getTime() < GONE_AFTER_MS);
  }

  private async matches(organizationId: string): Promise<Matches> {
    const rows = await this.prisma.plixTechnicianMatch.findMany({
      where: { organizationId },
      select: { holderKey: true, technician: { select: { id: true, displayName: true } } },
    });
    return new Map(rows.map((row) => [row.holderKey, { id: row.technician.id, name: row.technician.displayName }]));
  }
}

function connectionOf(config: PlixConfig | null, reading: PlixReading | null, now: Date): CameraConnection {
  const lastReadAt = reading?.lastReadAt?.toISOString() ?? null;
  if (!config) return { state: 'NOT_CONFIGURED', lastReadAt, problem: null };
  const known = reading?.problemCode ? PROBLEMS[reading.problemCode] : undefined;
  if (known) return { state: 'FAILING', lastReadAt, problem: known };
  if (!reading?.lastReadAt)
    return reading?.problemCode ? { state: 'FAILING', lastReadAt, problem: 'Plix has not answered yet.' } : { state: 'WAITING', lastReadAt, problem: null };
  if (now.getTime() - reading.lastReadAt.getTime() > FAILING_AFTER_MS) return { state: 'FAILING', lastReadAt, problem: null };
  return { state: 'WORKING', lastReadAt, problem: null };
}

function consoleCamera(camera: PlixCamera, open: boolean, matches: Matches, asOf: Date): ConsoleCamera {
  const holderKey = holderKeyOf({ personId: camera.personId, cameraId: camera.id });
  const technician = matches.get(holderKey);
  const heard = cameraHeardRecently(camera.lastSeenAt, asOf);
  const onShift = camera.shiftActive && heard;
  return {
    id: camera.id,
    name: camera.name,
    holderKey,
    personName: technician?.name ?? camera.personName,
    technicianId: technician?.id ?? null,
    onShift,
    silent: open && !heard,
    recording: onShift && camera.isRecording,
    recordingSince: onShift && camera.isRecording ? (camera.recordingSince?.toISOString() ?? null) : null,
    charging: camera.isCharging,
    batteryLevel: camera.batteryLevel,
    lastSeenAt: camera.lastSeenAt?.toISOString() ?? null,
  };
}

function shiftOf(shift: Held, matches: Matches): CameraShift {
  const technician = matches.get(holderKeyOf(shift));
  return {
    id: shift.id,
    cameraId: shift.cameraId,
    cameraName: shift.camera.name,
    personName: technician?.name ?? shift.personName,
    technicianId: technician?.id ?? null,
    startedAt: shift.startedAt.toISOString(),
    startedAfter: shift.startedAfter?.toISOString() ?? null,
    lastOnAt: shift.lastOnAt.toISOString(),
    endedAt: shift.endedAt?.toISOString() ?? null,
  };
}
