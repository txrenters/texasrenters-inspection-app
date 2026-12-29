import { Inject, Injectable, Logger } from '@nestjs/common';
import type { PlixCamera } from '@prisma/client';
import { UserRole, cameraHeardRecently, technicianNamed } from '@texasrenters/shared';

import { PrismaService } from '../../common/prisma.service';
import { PlixClient, PlixError, type PlixDevice } from './plix.client';
import { getPlixConfig } from './plix.config';

/**
 * Plix allows 120 reads of the cameras an hour, shared by every server and
 * anything else that holds the key. One a minute is half of them.
 */
export const READ_EVERY_MS = 60_000;
/** The minute's timer fires a few milliseconds early or late: due must not be a whole minute away. */
const EARLY_MS = 5_000;
/** A camera not heard from for this long has ended its shift, whenever it is heard again: an evening off is not a shift. */
export const SILENCE_ENDS_A_SHIFT_MS = 4 * 60 * 60 * 1000;

/** Which person -- or, where Plix names nobody on it, which camera -- a shift's hours belong to. */
export const holderKeyOf = (of: { personId: string | null; cameraId: string }) =>
  of.personId ? `person:${of.personId}` : `camera:${of.cameraId}`;

export interface OpenShift {
  startedAt: Date;
  lastOnAt: Date;
  personId: string | null;
}

export interface ShiftChange {
  /** The open shift is over, at this time. */
  endedAt?: Date;
  /** The open shift goes on, last known on at this time. */
  lastOnAt?: Date;
  /** A new one has started. */
  started?: { startedAt: Date; startedAfter: Date | null; lastOnAt: Date };
}

/**
 * What one reading of one camera does to its shift.
 *
 * Plix says only whether a camera is on shift now, and says the last thing it
 * heard for ever. So "on" is believed only of a camera heard from in the last
 * half hour, "off" always, and silence neither ends a shift nor adds to it --
 * until it has gone on longer than any break.
 */
export function shiftChange(input: {
  open: OpenShift | null;
  /** The read before this one, which did not find it on shift; null when there was none. */
  readBefore: Date | null;
  now: Date;
  /** Null when Plix no longer lists the camera. */
  camera: { shiftActive: boolean; lastSeenAt: Date | null; online: boolean | null; personId: string | null } | null;
}): ShiftChange {
  const { camera, now } = input;
  let open = input.open;
  let offSince = input.readBefore;
  const change: ShiftChange = {};
  const heardAt = heardOf(camera, now);
  const on = Boolean(camera?.shiftActive) && cameraHeardRecently(heardAt, now);
  const end = (at: Date) => {
    change.endedAt = new Date(Math.max(at.getTime(), open!.startedAt.getTime()));
    offSince = change.endedAt;
    open = null;
  };

  if (open && (on ? heardAt! : now).getTime() - open.lastOnAt.getTime() > SILENCE_ENDS_A_SHIFT_MS) end(open.lastOnAt);
  // Handed over with the shift still running: one person's hours end where the next one's start.
  if (open && on && open.personId && camera!.personId && open.personId !== camera!.personId) end(now);
  if (open && camera && !camera.shiftActive) end(heardAt && heardAt > open.lastOnAt ? heardAt : now);

  if (on && open) change.lastOnAt = heardAt! > open.lastOnAt ? heardAt! : open.lastOnAt;
  if (on && !open) {
    const startedAt = offSince && heardAt! <= offSince ? now : heardAt!;
    change.started = { startedAt, startedAfter: offSince, lastOnAt: startedAt };
  }
  return change;
}

/** When a camera was last heard: Plix's time for it, never later than now, or now when it is online and gave none. */
const heardOf = (camera: { lastSeenAt: Date | null; online: boolean | null } | null, now: Date): Date | null => {
  if (!camera) return null;
  if (!camera.lastSeenAt) return camera.online ? now : null;
  return camera.lastSeenAt > now ? now : camera.lastSeenAt;
};

export type ReadOutcome = 'OFF' | 'NOT_DUE' | 'READ' | 'FAILED';

/**
 * Reads the office's cameras from Plix once a minute (2026-12-30) and keeps
 * what each said and when its shifts started and ended.
 *
 * However many servers run, one of them reads: the minute is claimed in the
 * database before Plix is asked. Nobody opening the page asks Plix anything.
 */
@Injectable()
export class PlixReaderService {
  private readonly logger = new Logger(PlixReaderService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PlixClient) private readonly plix: PlixClient,
  ) {}

  /** Run under the organization the key belongs to. */
  async readIfDue(now = new Date()): Promise<ReadOutcome> {
    const config = getPlixConfig();
    if (!config) return 'OFF';
    const { organizationId } = config;
    await this.prisma.plixReading.createMany({ data: [{ organizationId, nextReadAt: now }], skipDuplicates: true });
    const claimed = await this.prisma.plixReading.updateMany({
      where: { organizationId, nextReadAt: { lte: now } },
      data: { nextReadAt: new Date(now.getTime() + READ_EVERY_MS - EARLY_MS) },
    });
    if (claimed.count !== 1) return 'NOT_DUE';

    const before = await this.prisma.plixReading.findUnique({ where: { organizationId }, select: { problemCode: true } });
    let devices: PlixDevice[];
    try {
      devices = await this.plix.devices(config);
    } catch (error) {
      const code = error instanceof PlixError ? error.code : 'PLIX_FAILED';
      const wait = error instanceof PlixError ? error.retryAfterSeconds : null;
      await this.prisma.plixReading.update({
        where: { organizationId },
        data: { problemCode: code, ...(wait ? { nextReadAt: new Date(now.getTime() + Math.max(READ_EVERY_MS - EARLY_MS, wait * 1_000)) } : {}) },
      });
      // Said once, not once a minute, for as long as it lasts.
      if (before?.problemCode !== code)
        this.logger.warn({ event: 'plix_read_failed', organizationId, code, plixCode: error instanceof PlixError ? error.plixCode : null });
      return 'FAILED';
    }

    const stored = await this.prisma.plixCamera.findMany({
      where: { organizationId },
      include: { shifts: { where: { endedAt: null }, take: 1 } },
    });
    const byDevice = new Map(stored.map((camera) => [camera.plixDeviceId, camera]));
    const listed = new Set<string>();
    for (const device of devices) {
      if (listed.has(device.deviceId)) continue;
      listed.add(device.deviceId);
      await this.keep(organizationId, device, byDevice.get(device.deviceId) ?? null, now);
    }
    // A camera Plix no longer lists still has to have its shift come to an end.
    for (const camera of stored) if (!listed.has(camera.plixDeviceId) && camera.shifts[0]) await this.applyToMissing(camera.shifts[0], now);
    await this.matchSameNames(organizationId);

    await this.prisma.plixReading.update({ where: { organizationId }, data: { lastReadAt: now, problemCode: null } });
    if (before?.problemCode) this.logger.log({ event: 'plix_read_recovered', organizationId, cameras: devices.length });
    return 'READ';
  }

  /** One camera's reading and what it does to its shift, together or not at all. */
  private async keep(
    organizationId: string,
    device: PlixDevice,
    stored: (PlixCamera & { shifts: { id: string; startedAt: Date; lastOnAt: Date; personId: string | null }[] }) | null,
    now: Date,
  ) {
    const person = device.assignedPersonnel[0] ?? null;
    const lastSeenAt = heardOf(device, now);
    const recording = device.isRecording && cameraHeardRecently(lastSeenAt, now);
    const data = {
      name: device.name ?? 'Camera without a name',
      personId: person?.personnelId ?? null,
      personName: person?.name ?? null,
      online: device.online,
      shiftActive: device.shiftActive,
      isRecording: device.isRecording,
      recordingSince: recording ? (stored?.recordingSince ?? now) : null,
      isCharging: device.isCharging,
      batteryLevel: device.batteryLevel,
      lastSeenAt,
      readAt: now,
    };
    const open = stored?.shifts[0] ?? null;
    const change = shiftChange({
      open,
      readBefore: stored?.readAt ?? null,
      now,
      camera: { shiftActive: device.shiftActive, lastSeenAt: device.lastSeenAt, online: device.online, personId: data.personId },
    });
    await this.prisma.$transaction(async (tx) => {
      const camera = await tx.plixCamera.upsert({
        where: { organizationId_plixDeviceId: { organizationId, plixDeviceId: device.deviceId } },
        create: { organizationId, plixDeviceId: device.deviceId, ...data },
        update: data,
        select: { id: true },
      });
      if (open && change.endedAt) await tx.plixShift.update({ where: { id: open.id }, data: { endedAt: change.endedAt } });
      if (open && change.lastOnAt)
        await tx.plixShift.update({
          where: { id: open.id },
          // Plix named nobody when it started, and does now: the shift is theirs.
          data: { lastOnAt: change.lastOnAt, ...(open.personId ? {} : { personId: data.personId, personName: data.personName }) },
        });
      if (change.started)
        await tx.plixShift.create({
          data: { organizationId, cameraId: camera.id, personId: data.personId, personName: data.personName, ...change.started },
        });
    });
  }

  private async applyToMissing(open: OpenShift & { id: string }, now: Date) {
    const { endedAt } = shiftChange({ open, readBefore: null, now, camera: null });
    if (endedAt) await this.prisma.plixShift.update({ where: { id: open.id }, data: { endedAt } });
  }

  /** A person with a technician's own name is that technician. Anything less certain is left for the office to say. */
  private async matchSameNames(organizationId: string) {
    const [cameras, matches] = await Promise.all([
      this.prisma.plixCamera.findMany({ where: { organizationId, personId: { not: null } }, select: { personId: true, personName: true } }),
      this.prisma.plixTechnicianMatch.findMany({ where: { organizationId }, select: { holderKey: true } }),
    ]);
    const known = new Set(matches.map((match) => match.holderKey));
    const unknown = cameras.filter((camera) => camera.personName && !known.has(`person:${camera.personId}`));
    if (!unknown.length) return;
    const technicians = await techniciansOf(this.prisma, organizationId);
    const found = unknown.flatMap((camera) => {
      const technician = technicianNamed(camera.personName, technicians);
      return technician ? [{ organizationId, holderKey: `person:${camera.personId}`, technicianId: technician.id }] : [];
    });
    if (found.length) await this.prisma.plixTechnicianMatch.createMany({ data: found, skipDuplicates: true });
  }
}

/** The organization's working technicians, by name. */
export async function techniciansOf(prisma: PrismaService, organizationId: string): Promise<{ id: string; name: string }[]> {
  const people = await prisma.userProfile.findMany({
    where: { isActive: true, memberships: { some: { organizationId, role: UserRole.INSPECTION_TECHNICIAN } } },
    select: { id: true, displayName: true },
    orderBy: { displayName: 'asc' },
  });
  return people.map((person) => ({ id: person.id, name: person.displayName }));
}
