import { Inject, Injectable, Logger } from '@nestjs/common';

import type { AuthenticatedUser } from '../common/auth';
import { PrismaService } from '../common/prisma.service';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

export interface MobilePushDeviceInput {
  expoPushToken: string;
  platform: 'ios' | 'android';
}

@Injectable()
export class MobilePushService {
  private readonly logger = new Logger(MobilePushService.name);

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  register(user: AuthenticatedUser, input: MobilePushDeviceInput) {
    return this.prisma.mobilePushDevice.upsert({
      where: { expoPushToken: input.expoPushToken },
      update: {
        userProfileId: user.id,
        platform: input.platform,
        isActive: true,
        lastSeenAt: new Date(),
      },
      create: {
        userProfileId: user.id,
        expoPushToken: input.expoPushToken,
        platform: input.platform,
      },
      select: { id: true, platform: true, isActive: true },
    });
  }

  async unregister(user: AuthenticatedUser, expoPushToken: string) {
    await this.prisma.mobilePushDevice.updateMany({
      where: { userProfileId: user.id, expoPushToken },
      data: { isActive: false },
    });
  }

  /**
   * Copy for the events a technician has to hear about with the app closed.
   *
   * Only kinds that put work back in their hands. The queue-churn kinds still
   * reach an open app over the socket; pushing every one of them is how people
   * learn to swipe the notification away without reading it.
   *
   * Mirrors the handset's own local-notification list, which fires instead of
   * this when no push token is registered.
   */
  private static readonly COPY: Partial<
    Record<string, { title: string; body: string; channelId: string }>
  > = {
    ASSIGNED: {
      title: 'New inspection assigned',
      body: 'A new inspection is ready in your TexasRenters workspace.',
      channelId: 'assignments',
    },
    REOPENED: {
      title: 'Inspection sent back',
      body: 'The office returned an inspection to you. Open it to read why.',
      channelId: 'assignments',
    },
    EVIDENCE_REQUESTED: {
      title: 'More evidence requested',
      body: 'The office asked for more evidence on one of your areas.',
      channelId: 'assignments',
    },
    /**
     * An area was added to an inspection the technician is already carrying.
     *
     * This qualifies under the rule above — it is not queue churn, it is more
     * rooms to walk, and a technician who has already left the property needs to
     * know before they drive away rather than at their next sixty-second poll.
     */
    UPDATED: {
      title: 'Inspection updated',
      body: 'The office added an area to one of your inspections.',
      channelId: 'assignments',
    },
    /**
     * A job taken off the technician's schedule: cancelled in the console, or
     * its visit cancelled or deleted in Jobber (the office, 2026-10-07: "notify
     * and remove"). Worth a push because they may be driving to it.
     */
    CANCELLED: {
      title: 'Inspection cancelled',
      body: 'One of your inspections was cancelled and is off your schedule.',
      channelId: 'assignments',
    },
    /**
     * Jobber's "Team reminder", set on a visit only this app has (2026-12-22):
     * the office asked for it, for this visit, so it is not queue churn. The
     * body names the visit and its hour; this is what is said when it cannot.
     */
    VISIT_REMINDER: {
      title: 'Visit reminder',
      body: 'One of your visits is coming up.',
      channelId: 'assignments',
    },
  };

  /** The copy for one event, naming the job when the event says which. */
  static copyFor(kind: string, detail?: string) {
    const copy = MobilePushService.COPY[kind];
    if (!copy) return undefined;
    if (kind === 'CANCELLED' && detail)
      return { ...copy, body: `${detail} was cancelled and is off your schedule.` };
    if (kind === 'VISIT_REMINDER' && detail) return { ...copy, body: detail };
    return copy;
  }

  /**
   * Delivers one event to every device this technician has registered.
   *
   * Best effort throughout: a push that cannot be delivered must never fail the
   * admin action that triggered it, so every path here logs and returns.
   */
  async send(kind: string, technicianId: string, inspectionId: string, detail?: string) {
    const copy = MobilePushService.copyFor(kind, detail);
    if (!copy) return;
    const devices = await this.prisma.mobilePushDevice.findMany({
      where: { userProfileId: technicianId, isActive: true },
      select: { expoPushToken: true },
    });
    if (devices.length === 0) {
      // Not a fault — a technician who has never opened the app has no token.
      // Logged anyway because it is otherwise indistinguishable from a delivery
      // failure, and "the push was never attempted" is the answer half the time.
      this.logger.log({
        event: 'technician_push_skipped',
        reason: 'no_active_device',
        kind,
        technicianId,
      });
      return;
    }
    try {
      const response = await fetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(
          devices.map(({ expoPushToken }) => ({
            to: expoPushToken,
            ...copy,
            sound: 'default',
            data: { inspectionId, kind },
          })),
        ),
      });
      if (!response.ok) throw new Error(`Expo push service returned ${response.status}.`);
      await this.retireUnregistered(devices, response);
    } catch (error) {
      this.logger.warn({
        event: 'technician_push_failed',
        kind,
        technicianId,
        inspectionId,
        reason: error instanceof Error ? error.message : 'Unknown push delivery error',
      });
    }
  }

  /**
   * Reads Expo's per-ticket verdicts: retires dead tokens, logs the rest.
   *
   * A 200 from Expo means the batch was accepted, not that it was delivered:
   * per-ticket errors ride in the body. `DeviceNotRegistered` is the one that
   * matters — the app was uninstalled or the token rotated — and without this
   * that row stays active forever, so every future push to that technician is
   * silently swallowed. Which is indistinguishable, from their side, from the
   * notification never being sent.
   */
  private async retireUnregistered(devices: { expoPushToken: string }[], response: Response) {
    const payload = (await response.json().catch(() => null)) as {
      data?: { status?: string; message?: string; details?: { error?: string } }[];
    } | null;
    const dead: string[] = [];
    const rejected: { error: string; message?: string }[] = [];
    (payload?.data ?? []).forEach((ticket, index) => {
      if (ticket?.status !== 'error') return;
      if (ticket.details?.error === 'DeviceNotRegistered') {
        const token = devices[index]?.expoPushToken;
        if (token) dead.push(token);
        return;
      }
      rejected.push({ error: ticket.details?.error ?? 'Unspecified', message: ticket.message });
    });
    // Everything that is not DeviceNotRegistered used to be dropped on the
    // floor. That is why an EAS project with no FCM credential looked exactly
    // like a successful send: Expo answers 200, refuses every message in the
    // body, and nothing here read the body. These tickets are the only evidence
    // that a push failed, so they must reach the log.
    if (rejected.length)
      this.logger.warn({
        event: 'technician_push_rejected',
        count: rejected.length,
        tickets: rejected,
      });
    if (!dead.length) return;
    await this.prisma.mobilePushDevice.updateMany({
      where: { expoPushToken: { in: dead } },
      data: { isActive: false },
    });
    this.logger.log({ event: 'push_devices_retired', count: dead.length });
  }
}
