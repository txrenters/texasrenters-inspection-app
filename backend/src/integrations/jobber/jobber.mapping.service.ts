import { Inject, Injectable, Logger } from '@nestjs/common';
import { JobberLinkMethod, JobberLinkStatus, JobberVisitImportStatus } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';

import type { AuthenticatedUser } from '../../common/auth';
import { ApplicationError } from '../../common/errors';
import { PrismaService } from '../../common/prisma.service';
import { PORTFOLIO_VISIBLE } from '../../admin/inspection-creation';
import {
  addressKeyCandidates,
  buildBuildingIndex,
  clientNameAsAddress,
  type AddressMatch,
  type BuildingIndex,
  formatJobberAddress,
  looseAddressKey,
  matchBuildingByAddressOrName,
  normalizeAddressKey,
} from './jobber.address';

export type { BuildingIndex } from './jobber.address';

export interface JobberPropertyDescriptor {
  jobberPropertyId: string;
  jobberClientId?: string | null;
  jobberClientName?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
}

/** The address Jobber keeps on a property, as a visit carries it. */
const visitAddressSchema = z.object({
  street1: z.string().nullish(),
  street2: z.string().nullish(),
  city: z.string().nullish(),
  province: z.string().nullish(),
  postalCode: z.string().nullish(),
});

/**
 * A held visit's stored payload, read for its property and client alone.
 *
 * Not the whole visit schema: a payload written months ago may lack a field
 * added since, and an address that cannot be asked again for want of an
 * unrelated field is the very thing `recheckHeld` exists to end.
 */
const heldVisitSchema = z.object({
  client: z.object({ id: z.string().nullish(), name: z.string().nullish() }).nullish(),
  property: z.object({ id: z.string().min(1), address: visitAddressSchema.nullish() }).nullish(),
});

/**
 * The property a Jobber visit names, as `resolveProperty` reads it.
 *
 * The one reading of it, for the sync and for the re-check of held addresses
 * alike, so the two can never ask the matcher different questions about the
 * same property.
 */
export function jobberPropertyOf(
  property: { id: string; address?: z.infer<typeof visitAddressSchema> | null },
  client?: { id?: string | null; name?: string | null } | null,
): JobberPropertyDescriptor {
  return {
    jobberPropertyId: property.id,
    jobberClientId: client?.id ?? null,
    jobberClientName: client?.name ?? null,
    addressLine1: property.address?.street1 ?? null,
    addressLine2: property.address?.street2 ?? null,
    city: property.address?.city ?? null,
    state: property.address?.province ?? null,
    postalCode: property.address?.postalCode ?? null,
  };
}

/**
 * How many held addresses one sync asks again. Far above the queue's usual
 * dozen; a bound only so a queue that grew without anyone noticing costs one
 * page a run, not all of it.
 */
const HELD_RECHECK_LIMIT = 200;

/**
 * Turns Jobber properties into the Propertyware records an inspection needs.
 *
 * Every unresolved property becomes a row rather than a silent skip. That is
 * the whole design: the office finds out a property needs mapping when the
 * first visit is *seen*, not when a technician is due at a door nobody can
 * name.
 */
/**
 * The visit states that are actually waiting on somebody mapping a property.
 *
 * PENDING is unscheduled in Jobber and becomes importable the moment it gets a
 * date; UNMATCHED_PROPERTY is blocked on the mapping itself. Every other state
 * is finished with: IMPORTED succeeded, SKIPPED_COMPLETE happened before we saw
 * it, SKIPPED_NOT_SYNCED is not an inspection, REJECTED and IGNORED were
 * decided.
 */
const AWAITING_MAPPING = [
  JobberVisitImportStatus.PENDING,
  JobberVisitImportStatus.UNMATCHED_PROPERTY,
];

/**
 * A Jobber property's invoices that are on no property's page yet, put on the
 * building it was just linked to (2026-11-05). Only those with none: an invoice
 * matched through the visit it bills keeps that visit's building.
 */
async function linkInvoices(
  db: Pick<Prisma.TransactionClient, 'invoice'>,
  organizationId: string,
  jobberPropertyId: string,
  propertywareBuildingId: string,
) {
  const { count } = await db.invoice.updateMany({
    where: { organizationId, jobberPropertyId, propertywareBuildingId: null },
    data: { propertywareBuildingId },
  });
  return count;
}

@Injectable()
export class JobberMappingService {
  private readonly logger = new Logger(JobberMappingService.name);

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * The address index for one organization's inspectable buildings.
   *
   * Built once and passed into `resolveProperty` for each property, so a sync
   * run over hundreds of visits reads the building set once rather than per
   * visit.
   */
  async buildingIndex(organizationId: string): Promise<BuildingIndex> {
    const buildings = await this.prisma.propertywareBuilding.findMany({
      where: { organizationId, isActive: true, ...PORTFOLIO_VISIBLE },
      select: { id: true, name: true, addressLine1: true, postalCode: true },
    });
    return buildBuildingIndex(buildings);
  }

  /**
   * Records what we know about a Jobber property and resolves it if it can be
   * resolved unambiguously.
   *
   * A previously LINKED or IGNORED row is never re-decided: a human's answer
   * outranks the matcher, and re-running address matching over a corrected link
   * would quietly undo the correction on the next sync.
   */
  async resolveProperty(
    organizationId: string,
    property: JobberPropertyDescriptor,
    index: BuildingIndex,
  ) {
    const existing = await this.prisma.jobberPropertyLink.findUnique({
      where: {
        organizationId_jobberPropertyId: {
          organizationId,
          jobberPropertyId: property.jobberPropertyId,
        },
      },
    });
    if (
      existing &&
      (existing.status === JobberLinkStatus.LINKED || existing.status === JobberLinkStatus.IGNORED)
    )
      return existing;

    const { normalizedAddressKey, resolution } = await this.decide(organizationId, property, index);
    const data = {
      jobberClientId: property.jobberClientId ?? null,
      jobberClientName: property.jobberClientName ?? null,
      jobberAddress: formatJobberAddress(property),
      normalizedAddressKey: normalizedAddressKey || null,
      ...resolution,
    };
    const link = await this.prisma.jobberPropertyLink.upsert({
      where: {
        organizationId_jobberPropertyId: {
          organizationId,
          jobberPropertyId: property.jobberPropertyId,
        },
      },
      create: { organizationId, jobberPropertyId: property.jobberPropertyId, ...data },
      update: data,
    });
    // Linked just now, by the matcher: its invoices read before it was find their page too.
    if (link.status === JobberLinkStatus.LINKED && link.propertywareBuildingId)
      await linkInvoices(this.prisma, organizationId, link.jobberPropertyId, link.propertywareBuildingId);
    return link;
  }

  /**
   * Every held address asked again, against the properties active now
   * (2026-12-16).
   *
   * A link is decided when the sync reads one of its visits, and the sync
   * reads seven days back. So a property that became active in Propertyware
   * after its only visit had aged out of that window was never asked about
   * again: a finished move-in sat in the queue saying "No active property
   * matches this address" while the property it named was active here with
   * that very address, and the move-in never became the inspection a later
   * move-out is compared against.
   *
   * Asked from the newest held visit's stored payload, so it costs Jobber
   * nothing; and written only when the answer changed, so a queue nobody can
   * clear yet is not re-stamped, and re-ordered, every five minutes. A person's
   * answer is never revisited: only UNMATCHED and AMBIGUOUS rows are read, and
   * `resolveProperty` returns a LINKED or IGNORED row untouched.
   *
   * Returns the links it linked, whose held visits the sync then fetches.
   */
  async recheckHeld(organizationId: string, index: BuildingIndex) {
    const held = await this.prisma.jobberPropertyLink.findMany({
      where: {
        organizationId,
        status: { in: [JobberLinkStatus.UNMATCHED, JobberLinkStatus.AMBIGUOUS] },
        visitImports: { some: { status: { in: AWAITING_MAPPING } } },
      },
      orderBy: { updatedAt: 'desc' },
      take: HELD_RECHECK_LIMIT,
      select: {
        id: true,
        jobberPropertyId: true,
        status: true,
        propertywareBuildingId: true,
        visitImports: {
          where: { status: { in: AWAITING_MAPPING } },
          orderBy: { updatedAt: 'desc' },
          take: 1,
          select: { payload: true },
        },
      },
    });

    let changed = 0;
    const linked: string[] = [];
    for (const link of held) {
      const visit = heldVisitSchema.safeParse(link.visitImports[0]?.payload);
      // A payload with no property, or another property's, has nothing to say about this one.
      if (!visit.success || visit.data.property?.id !== link.jobberPropertyId) continue;
      const property = jobberPropertyOf(visit.data.property, visit.data.client);

      const { resolution } = await this.decide(organizationId, property, index);
      if (
        resolution.status === link.status &&
        resolution.propertywareBuildingId === link.propertywareBuildingId
      )
        continue;

      const decided = await this.resolveProperty(organizationId, property, index);
      changed += 1;
      if (decided.status === JobberLinkStatus.LINKED) linked.push(decided.id);
    }
    return { asked: held.length, changed, linked };
  }

  /**
   * What the matcher says about a Jobber property against the properties
   * active now, without writing it down.
   */
  private async decide(organizationId: string, property: JobberPropertyDescriptor, index: BuildingIndex) {
    /**
     * Two keys are tried, not one: Jobber puts a unit on its own line and
     * Propertyware writes it inline, so the folded form is the only one that
     * can match a unit-bearing address. The street-only key is recorded as the
     * link's own, because that is the address a person reads in the queue.
     */
    const candidates = addressKeyCandidates(
      property.addressLine1,
      property.addressLine2,
      property.postalCode,
    );
    const normalizedAddressKey = normalizeAddressKey(property.addressLine1, property.postalCode);
    const byAddress = matchBuildingByAddressOrName(
      index,
      candidates,
      looseAddressKey(property.addressLine1, property.postalCode),
    );
    // Only when the address had no answer at all: the client's name may carry
    // the unit Jobber's address leaves out (2026-12-16), never another house.
    const nameLine =
      byAddress.outcome === 'NONE'
        ? clientNameAsAddress(property.addressLine1, property.addressLine2, property.jobberClientName)
        : null;
    const match = nameLine
      ? matchBuildingByAddressOrName(
          index,
          addressKeyCandidates(nameLine, null, property.postalCode),
          looseAddressKey(nameLine, property.postalCode),
        )
      : byAddress;
    return {
      normalizedAddressKey,
      resolution: await this.resolutionFor(organizationId, match, normalizedAddressKey),
    };
  }

  /**
   * What a match means once the building's unit structure is taken into account.
   *
   * A confident address match is not on its own enough to book an inspection:
   * a building with active units needs to know *which* unit, and nothing in a
   * street address answers that. Rather than link the building and let the
   * visit fail later with UNIT_REQUIRED — which would put the failure on the
   * visit instead of on the mapping that caused it — the link itself is held
   * as ambiguous, where a person can resolve it once for every future visit.
   */
  private async resolutionFor(
    organizationId: string,
    match: AddressMatch,
    normalizedAddressKey: string,
  ) {
    if (match.outcome === 'NONE')
      return {
        status: JobberLinkStatus.UNMATCHED,
        method: null,
        propertywareBuildingId: null,
        unresolvedReason: normalizedAddressKey
          ? 'No active property matches this address.'
          : 'Jobber holds no street address and postal code for this property.',
      };
    if (match.outcome === 'AMBIGUOUS')
      return {
        status: JobberLinkStatus.AMBIGUOUS,
        method: null,
        propertywareBuildingId: null,
        unresolvedReason: `${match.buildingIds.length} properties share this address. Choose which one this is.`,
      };
    const activeUnits = await this.prisma.propertywareUnit.count({
      where: { buildingId: match.buildingId, organizationId, isActive: true },
    });
    if (activeUnits > 0)
      return {
        status: JobberLinkStatus.AMBIGUOUS,
        method: null,
        // Kept, even though the link is unresolved: it is a correct and useful
        // partial answer, and it lets the console offer that building's units
        // instead of making somebody search for the property again.
        propertywareBuildingId: match.buildingId,
        unresolvedReason: 'This property has units. Choose which unit Jobber means.',
      };
    // A match through the building's name too: its house number and ZIP are
    // the building's own, only the street is written the office's way.
    return {
      status: JobberLinkStatus.LINKED,
      method: JobberLinkMethod.ADDRESS_EXACT,
      propertywareBuildingId: match.buildingId,
      unresolvedReason: null,
    };
  }

  /**
   * Links waiting on a person, newest first, with what is blocked behind each.
   *
   * Only links with a visit still waiting on them. A queue is a list of work,
   * and this one was counting rows nothing would ever act on: 20 of its 26
   * entries were behind visits already completed in Jobber, which `processVisit`
   * skips before it ever re-resolves a property — so no amount of mapping would
   * have changed anything. It read as 26 blocked jobs when 1 was blocked.
   *
   * Nothing is lost by hiding them. The link rows stay, and one reappears the
   * moment a visit arrives that actually needs it.
   */
  async queue(user: AuthenticatedUser, limit = 50) {
    return this.prisma.jobberPropertyLink.findMany({
      where: {
        organizationId: user.organizationId,
        status: { in: [JobberLinkStatus.UNMATCHED, JobberLinkStatus.AMBIGUOUS] },
        visitImports: { some: { status: { in: AWAITING_MAPPING } } },
      },
      orderBy: { updatedAt: 'desc' },
      take: Math.min(limit, 200),
      select: {
        id: true,
        jobberPropertyId: true,
        jobberClientName: true,
        jobberAddress: true,
        status: true,
        unresolvedReason: true,
        propertywareBuildingId: true,
        propertywareBuilding: { select: { id: true, name: true } },
        updatedAt: true,
        /**
         * Counted the same way the queue is filtered.
         *
         * An unfiltered count says "12 visits held" about a property whose
         * twelve visits all happened months ago, which is the same overstatement
         * one level down.
         */
        _count: { select: { visitImports: { where: { status: { in: AWAITING_MAPPING } } } } },
      },
    });
  }

  /**
   * Visits that did not become inspections, and why.
   *
   * Separate from the property queue because the two need different actions: a
   * queue row is fixed by naming a property, a rejected visit is fixed in
   * Jobber — renaming it, giving it a date — or by approving a floor plan. Both
   * are lists of work, but not the same work.
   */

  /**
   * The people Jobber has assigned work to who are not technicians here.
   *
   * The counterpart of the property-link queue, and it exists for the same
   * reason: until somebody resolves a row, every visit that names that person
   * arrives unassigned and nobody is told. Seven had accumulated by 2026-09-22
   * -- six whose technicians had since been deactivated, and one whose account
   * was activated *after* the sync last looked, so a refusal from 3 September
   * sat there unrevisited.
   *
   * ── WHY THIS IS A QUEUE AND NOT A PROVISIONER ────────────────────────────
   *
   * Creating the account is deliberately a person's decision. Jobber's user
   * list would otherwise decide who can sign into this console -- a
   * subcontractor, an office administrator, a mistyped address -- and what
   * they would reach is tenant records and photographs of people's homes.
   * `TechnicianProvisioningService` already creates an account properly, with
   * an invitation and an audit row; this only says who is waiting for one.
   *
   * ── READ FROM THE VISITS, NOT FROM THE FAILURE MESSAGE ───────────────────
   *
   * `unknownAssigneeReason` writes a sentence for a human. Parsing it back
   * would make that sentence an interface nobody knew they had to keep. The
   * assignees are in the payloads, so they are read from there and checked
   * against the same rule `resolveAssignment` applies.
   */
  async assigneeQueue(user: AuthenticatedUser, limit = 50) {
    return this.prisma.$queryRaw<
      {
        name: string | null;
        email: string | null;
        visits: bigint;
        /**
         * Of those, the inspections left with nobody named.
         *
         * The number that matters, and narrower than it looks. A Jobber visit
         * can name several people and `resolveAssignment` takes the first it
         * recognises, so an unknown assignee beside a known one costs nothing.
         * Only an inspection with *no* current assignment is work nobody is
         * answerable for. The rest of a person's visits are cleaning, repairs
         * and work orders this system never wanted.
         */
        unassignedInspections: bigint;
        lastVisitOn: string | null;
        accountState: 'NONE' | 'DEACTIVATED' | 'NOT_A_TECHNICIAN';
      }[]
    >`
      WITH assignee AS (
        SELECT lower(node->'email'->>'raw') AS email,
               node->'name'->>'full'        AS name,
               visit.payload->>'startAt'    AS "startAt",
               visit."inspectionId"         AS "inspectionId"
          FROM "JobberVisitImport" AS visit,
               jsonb_array_elements(
                 CASE WHEN jsonb_typeof(visit.payload->'assignedUsers'->'nodes') = 'array'
                      THEN visit.payload->'assignedUsers'->'nodes'
                      ELSE '[]'::jsonb END
               ) AS node
         WHERE visit."organizationId" = ${user.organizationId}::uuid
      )
      SELECT assignee.name,
             assignee.email,
             count(*) AS visits,
             count(*) FILTER (
               WHERE assignee."inspectionId" IS NOT NULL
                 AND NOT EXISTS (
                   SELECT 1 FROM "InspectionAssignment" AS held
                    WHERE held."inspectionId" = assignee."inspectionId"
                      AND held."isCurrent"
                 )
             ) AS "unassignedInspections",
             max(assignee."startAt") AS "lastVisitOn",
             CASE
               WHEN account.id IS NULL THEN 'NONE'
               WHEN NOT EXISTS (
                 SELECT 1 FROM "OrganizationMember" AS member
                  WHERE member."userProfileId" = account.id
                    AND member."organizationId" = ${user.organizationId}::uuid
                    AND member.role = 'INSPECTION_TECHNICIAN'
               ) THEN 'NOT_A_TECHNICIAN'
               ELSE 'DEACTIVATED'
             END AS "accountState"
        FROM assignee
        LEFT JOIN "UserProfile" AS account ON lower(account.email) = assignee.email
       WHERE assignee.email IS NOT NULL
         -- The same rule resolveAssignment applies: an active technician of
         -- this organization. Anyone it would match is not waiting for anything.
         -- (No backticks in here: this is a template literal, and one would
         -- end the query where it stood.)
         AND NOT (
           account."isActive" = true
           AND EXISTS (
             SELECT 1 FROM "OrganizationMember" AS member
              WHERE member."userProfileId" = account.id
                AND member."organizationId" = ${user.organizationId}::uuid
                AND member.role = 'INSPECTION_TECHNICIAN'
           )
         )
       GROUP BY assignee.name, assignee.email, account.id
       ORDER BY count(*) FILTER (
                  WHERE assignee."inspectionId" IS NOT NULL
                    AND NOT EXISTS (
                      SELECT 1 FROM "InspectionAssignment" AS held
                       WHERE held."inspectionId" = assignee."inspectionId"
                         AND held."isCurrent"
                    )
                ) DESC,
                count(*) DESC, assignee.name
       LIMIT ${Math.min(limit, 200)}
    `.then((rows) =>
      // Postgres counts come back as bigint, which does not survive JSON.
      rows.map((row) => ({
        ...row,
        visits: Number(row.visits),
        unassignedInspections: Number(row.unassignedInspections),
      })),
    );
  }

  async visitImports(
    user: AuthenticatedUser,
    query: { status?: JobberVisitImportStatus; limit?: number },
  ) {
    return this.prisma.jobberVisitImport.findMany({
      where: {
        organizationId: user.organizationId,
        status: query.status ?? {
          in: [JobberVisitImportStatus.REJECTED, JobberVisitImportStatus.UNMATCHED_PROPERTY],
        },
      },
      orderBy: { lastAttemptAt: 'desc' },
      take: Math.min(query.limit ?? 50, 200),
      select: {
        id: true,
        jobberVisitId: true,
        jobberJobId: true,
        status: true,
        failureCode: true,
        failureMessage: true,
        attempts: true,
        lastAttemptAt: true,
        inspectionId: true,
        link: {
          select: { id: true, jobberAddress: true, jobberClientName: true, status: true },
        },
      },
    });
  }

  /**
   * An administrator's answer, which outranks anything the matcher decided.
   *
   * Validates the whole chain — building, then unit within it, then lease
   * within that — rather than trusting the ids sent, because this is the point
   * where a mistyped id becomes "inspections filed against the wrong property"
   * for every future visit rather than for one.
   */
  async link(
    user: AuthenticatedUser,
    linkId: string,
    input: { buildingId: string; unitId?: string | null; leaseId?: string | null },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.jobberPropertyLink.findFirst({
        where: { id: linkId, organizationId: user.organizationId },
        select: { id: true, jobberPropertyId: true },
      });
      if (!existing)
        throw new ApplicationError(404, 'JOBBER_LINK_NOT_FOUND', 'That Jobber property link was not found.');

      const building = await tx.propertywareBuilding.findFirst({
        where: {
          id: input.buildingId,
          organizationId: user.organizationId,
          isActive: true,
          ...PORTFOLIO_VISIBLE,
        },
        select: { id: true },
      });
      if (!building)
        throw new ApplicationError(
          422,
          'INVALID_ACTIVE_PROPERTY',
          'Select an active synchronized property.',
        );

      const unit = input.unitId
        ? await tx.propertywareUnit.findFirst({
            where: {
              id: input.unitId,
              organizationId: user.organizationId,
              buildingId: building.id,
              isActive: true,
            },
            select: { id: true },
          })
        : null;
      if (input.unitId && !unit)
        throw new ApplicationError(
          422,
          'INVALID_ACTIVE_UNIT',
          'Select an active unit belonging to this property.',
        );
      // The same rule the inspection rules enforce, applied here so it fails
      // against the mapping rather than against every visit that uses it.
      if (!unit) {
        const activeUnits = await tx.propertywareUnit.count({
          where: { buildingId: building.id, organizationId: user.organizationId, isActive: true },
        });
        if (activeUnits > 0)
          throw new ApplicationError(
            422,
            'UNIT_REQUIRED',
            'This property has units. Select which unit this Jobber property is.',
          );
      }
      if (input.leaseId && !unit)
        throw new ApplicationError(
          422,
          'LEASE_REQUIRES_UNIT',
          'Select the lease unit before selecting a lease.',
        );
      const lease = input.leaseId
        ? await tx.propertywareLease.findFirst({
            where: {
              id: input.leaseId,
              organizationId: user.organizationId,
              unitId: unit!.id,
              isActive: true,
            },
            select: { id: true },
          })
        : null;
      if (input.leaseId && !lease)
        throw new ApplicationError(
          422,
          'INVALID_LEASE_RELATIONSHIP',
          'The selected lease is not valid for this unit.',
        );

      const link = await tx.jobberPropertyLink.update({
        where: { id: linkId },
        data: {
          status: JobberLinkStatus.LINKED,
          method: JobberLinkMethod.MANUAL,
          propertywareBuildingId: building.id,
          propertywareUnitId: unit?.id ?? null,
          propertywareLeaseId: lease?.id ?? null,
          unresolvedReason: null,
          linkedByUserId: user.id,
          linkedAt: new Date(),
        },
      });
      // Everything that was waiting on this mapping becomes eligible again.
      // Without this the queue would clear while the visits behind it stayed
      // stuck, which reads as "resolved" and inspects nothing.
      const released = await tx.jobberVisitImport.updateMany({
        where: { linkId, status: JobberVisitImportStatus.UNMATCHED_PROPERTY },
        data: { status: JobberVisitImportStatus.PENDING, failureCode: null, failureMessage: null },
      });
      const invoices = await linkInvoices(tx, user.organizationId, link.jobberPropertyId, building.id);
      await this.audit(tx, user, 'JOBBER_PROPERTY_LINKED', link.id, {
        jobberPropertyId: link.jobberPropertyId,
        propertywareBuildingId: building.id,
        propertywareUnitId: unit?.id ?? null,
        propertywareLeaseId: lease?.id ?? null,
        releasedVisits: released.count,
        linkedInvoices: invoices,
      });
      return { id: link.id, status: link.status, releasedVisits: released.count };
    });
  }

  /**
   * Marks a Jobber property as not ours to inspect.
   *
   * Kept as a row rather than deleted so the next sync does not re-offer it,
   * and so the decision has an owner if it later turns out to be wrong.
   */
  async ignore(user: AuthenticatedUser, linkId: string, reason?: string | null) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.jobberPropertyLink.findFirst({
        where: { id: linkId, organizationId: user.organizationId },
        select: { id: true, jobberPropertyId: true },
      });
      if (!existing)
        throw new ApplicationError(404, 'JOBBER_LINK_NOT_FOUND', 'That Jobber property link was not found.');
      const link = await tx.jobberPropertyLink.update({
        where: { id: linkId },
        data: {
          status: JobberLinkStatus.IGNORED,
          method: JobberLinkMethod.MANUAL,
          unresolvedReason: reason?.trim() || 'Marked as not inspectable.',
          linkedByUserId: user.id,
          linkedAt: new Date(),
        },
      });
      await tx.jobberVisitImport.updateMany({
        where: { linkId, status: JobberVisitImportStatus.UNMATCHED_PROPERTY },
        data: { status: JobberVisitImportStatus.IGNORED },
      });
      await this.audit(tx, user, 'JOBBER_PROPERTY_IGNORED', link.id, {
        jobberPropertyId: link.jobberPropertyId,
        reason: link.unresolvedReason,
      });
      return { id: link.id, status: link.status };
    });
  }

  private audit(
    tx: Prisma.TransactionClient,
    user: AuthenticatedUser,
    action: string,
    entityId: string,
    metadata: object,
  ) {
    return tx.auditLog.create({
      data: {
        organizationId: user.organizationId,
        actorUserId: user.id,
        action,
        entityType: 'JobberPropertyLink',
        entityId,
        metadata: metadata as Prisma.InputJsonValue,
      },
    });
  }
}
