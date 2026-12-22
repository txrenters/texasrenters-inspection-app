import { Inject, Injectable } from '@nestjs/common';
import { IT_SWITCHES, IT_SWITCHES_OFF, type ItSwitchKey, type ItSwitches } from '@texasrenters/shared';

import { auditActor, type AuthenticatedUser } from '../common/auth';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';

const KEYS: readonly string[] = IT_SWITCHES.map((item) => item.key);

/**
 * IT tools > Switches (the office, 2026-12-22: "can we have toggle button on
 * for switching on ... put it in it tools"). One row an organization; no row
 * is every switch off. A turn that changes nothing writes nothing, and one
 * that does is written to the audit log with what it was and what it became.
 */
@Injectable()
export class ItSwitchesService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async read(user: Pick<AuthenticatedUser, 'organizationId'>): Promise<ItSwitches> {
    const row = await this.prisma.itSwitches.findUnique({
      where: { organizationId: user.organizationId },
      select: { appVisitScheduleLater: true },
    });
    return { ...IT_SWITCHES_OFF, ...row };
  }

  async set(user: AuthenticatedUser, key: string, on: boolean): Promise<ItSwitches> {
    if (!KEYS.includes(key)) throw new ApplicationError(404, 'IT_SWITCH_UNKNOWN', 'There is no switch by that name.');
    const name = key as ItSwitchKey;
    const organizationId = user.organizationId;
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.itSwitches.findUnique({ where: { organizationId }, select: { [name]: true } });
      const was = Boolean(before?.[name]);
      if (was === on) return;
      await tx.itSwitches.upsert({ where: { organizationId }, create: { organizationId, [name]: on }, update: { [name]: on } });
      await tx.auditLog.create({
        data: {
          organizationId,
          ...auditActor(user),
          action: 'IT_SWITCH_CHANGED',
          entityType: 'ItSwitches',
          entityId: organizationId,
          metadata: { switch: name, from: was, to: on },
        },
      });
    });
    return this.read(user);
  }
}
