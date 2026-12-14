import { Inject, Injectable } from '@nestjs/common';
import { InspectionStatus, Prisma, StockMovementKind, StockSlipKind, UserRole } from '@prisma/client';
import {
  STOCK_SLIPS_SHOWN,
  pieceCode,
  stockSlipProblem,
  stockSlipSeries,
  type PostStockSlipInput,
  type ReverseStockSlipInput,
  type StockSlipChoices,
  type StockSlipList,
  type StockSlipRow,
} from '@texasrenters/shared';

import { auditActor, type AuthenticatedUser } from '../common/auth';
import { businessDate } from '../common/business-day';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { shownItem } from './deleted-items';
import { nextDocumentCode } from './purchasing-settings';
import { assertStockNotFrozen } from './stock-freeze';
import { TruckStockService } from './truck-stock.service';

/**
 * Withdrawals, returns and moves (2026-11-19, phase 5 of the inventory and
 * purchasing plan). The office records what a technician took for a visit or
 * a van, what came back, and stock moved between places.
 *
 * A slip is posted whole or not at all, once a press (its request key), and
 * writes the stock movements itself: out of the place it leaves, into the
 * place it goes. Stock moves at what the item cost on average at that moment,
 * so a withdrawal has a cost and a move changes no value. A slip is never
 * edited: a wrong one is reversed, with a reason.
 *
 * Nobody takes out more than is there. That is said here in the office's
 * words, and held by the ledger's own check when two slips race for the same
 * stock. A visit a withdrawal names is one of the technician's own.
 *
 * Every slip and reversal is audited. Nothing here calls anything billed:
 * the tab reads when it opens and after its own saves.
 */

const ENTITY = 'StockSlip';
/** A technician's visits for one day never come near this; it bounds the read. */
const MOST_VISITS = 60;

const text = (value: string | null | undefined) => value?.trim().replace(/\s+/g, ' ') || null;
const dateOf = (day: string) => new Date(`${day}T00:00:00.000Z`);
const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const taken = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
/** The ledger's own refusal of a level below nothing: two slips reached for the same stock at once. */
const outOfStock = (error: unknown) => String((error as { message?: unknown } | null)?.message ?? error).includes('StockLevel_never_below_nothing');
/**
 * The ledger's own refusal while a yearly count is open (2026-12-14): a count opened
 * between the check and the write. Said as the check says it, never a 500 the phone
 * would keep sending.
 */
const frozen = (error: unknown) => String((error as { message?: unknown } | null)?.message ?? error).includes('StockCount_stock_is_frozen');
const FROZEN = () => new ApplicationError(409, 'STOCK_FROZEN', 'A yearly count has just been opened, so stock cannot move until it is posted or cancelled.');
/** "MOVE_OUT" as "Move out": a visit's kind, when Jobber gave it no title. */
const humanize = (value: string) => value.charAt(0) + value.slice(1).toLowerCase().replace(/_/g, ' ');

const VISIT = { id: true, jobberVisitTitle: true, inspectionType: true, propertywareBuilding: { select: { addressLine1: true } }, property: { select: { addressLine1: true } } } satisfies Prisma.InspectionSelect;
type Visit = Prisma.InspectionGetPayload<{ select: typeof VISIT }>;
const visitRow = (visit: Visit) => ({
  id: visit.id,
  title: visit.jobberVisitTitle?.trim() || humanize(visit.inspectionType),
  address: visit.propertywareBuilding?.addressLine1 ?? visit.property?.addressLine1 ?? null,
});

const SLIP = {
  id: true,
  number: true,
  kind: true,
  day: true,
  note: true,
  createdByName: true,
  createdAt: true,
  reversedAt: true,
  reversedByName: true,
  reverseReason: true,
  technician: { select: { id: true, displayName: true } },
  fromPlace: { select: { id: true, name: true } },
  toPlace: { select: { id: true, name: true } },
  inspection: { select: VISIT },
  lines: { select: { quantity: true, unitCostCents: true, pieces: true, item: { select: { code: true, name: true, deletedAt: true } } }, orderBy: { item: { codeKey: 'asc' } } },
} satisfies Prisma.StockSlipSelect;
type Slip = Prisma.StockSlipGetPayload<{ select: typeof SLIP }>;

function row(slip: Slip): StockSlipRow {
  return {
    id: slip.id,
    number: slip.number,
    kind: slip.kind,
    day: dayOf(slip.day),
    technician: slip.technician ? { id: slip.technician.id, name: slip.technician.displayName } : null,
    from: slip.fromPlace,
    to: slip.toPlace,
    visit: slip.inspection ? visitRow(slip.inspection) : null,
    note: slip.note,
    lines: slip.lines.map((line) => ({ itemCode: line.item.code, itemName: shownItem(line.item).name, quantity: line.quantity, unitCostCents: line.unitCostCents, pieces: line.pieces })),
    costCents: slip.lines.reduce((sum, line) => sum + line.quantity * line.unitCostCents, 0),
    by: slip.createdByName,
    at: slip.createdAt.toISOString(),
    reversed: slip.reversedAt ? { by: slip.reversedByName ?? 'Somebody', at: slip.reversedAt.toISOString(), reason: slip.reverseReason ?? '' } : null,
  };
}

@Injectable()
export class StockSlipsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TruckStockService) private readonly trucks: TruckStockService,
  ) {}

  /** The latest slips, newest first; one technician's when asked. */
  async list(user: AuthenticatedUser, technicianId?: string): Promise<StockSlipList> {
    const slips = await this.prisma.stockSlip.findMany({
      where: { organizationId: user.organizationId, ...(technicianId ? { technicianId } : {}) },
      select: SLIP,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: STOCK_SLIPS_SHOWN,
    });
    return { slips: slips.map(row) };
  }

  /** What the form chooses from, what is where, and the chosen technician's visits for the day: five reads at most. */
  async choices(user: AuthenticatedUser, technicianId?: string, day: string = businessDate()): Promise<StockSlipChoices> {
    const organizationId = user.organizationId;
    const [members, places, items, levels, visits] = await Promise.all([
      this.prisma.organizationMember.findMany({
        where: { organizationId, role: UserRole.INSPECTION_TECHNICIAN, userProfile: { isActive: true } },
        select: { userProfile: { select: { id: true, displayName: true } } },
      }),
      this.prisma.stockPlace.findMany({ where: { organizationId, active: true }, select: { id: true, name: true, kind: true, technicianId: true }, orderBy: [{ kind: 'asc' }, { nameKey: 'asc' }] }),
      this.prisma.stockItem.findMany({ where: { organizationId, active: true }, select: { id: true, code: true, name: true, unit: true }, orderBy: { codeKey: 'asc' } }),
      this.prisma.stockLevel.findMany({ where: { organizationId, quantity: { gt: 0 } }, select: { itemId: true, placeId: true, quantity: true } }),
      technicianId
        ? this.prisma.inspection.findMany({
            where: { organizationId, status: { not: InspectionStatus.CANCELLED }, scheduledAt: dateOf(day), assignments: { some: { isCurrent: true, technicianId } } },
            select: VISIT,
            orderBy: { createdAt: 'asc' },
            take: MOST_VISITS,
          })
        : [],
    ]);
    const technicians = new Map(members.map(({ userProfile }) => [userProfile.id, userProfile.displayName]));
    return {
      technicians: [...technicians].map(([id, name]) => ({ id, name })).sort((left, right) => left.name.localeCompare(right.name)),
      places,
      items,
      levels,
      visits: visits.map(visitRow),
      day,
    };
  }

  /** Posts a withdrawal, a return or a move: all of its lines or none. Sent twice with the same key it posts once. */
  async post(user: AuthenticatedUser, input: PostStockSlipInput): Promise<StockSlipList> {
    await this.write(user, input);
    return this.list(user);
  }

  /**
   * The posting itself, answering nothing: the office's page then reads its
   * list, and the phone (2026-11-19, phase 7) reads the technician's own job.
   */
  async write(user: AuthenticatedUser, input: PostStockSlipInput): Promise<void> {
    const organizationId = user.organizationId;
    const kind = input.kind;
    const move = kind === StockSlipKind.TRANSFER;
    // A move has nobody and no visit; a withdrawal has no place it goes to, a return none it leaves.
    const technicianId = move ? null : input.technicianId;
    const fromPlaceId = kind === StockSlipKind.RETURN ? null : input.fromPlaceId;
    const toPlaceId = kind === StockSlipKind.WITHDRAWAL ? null : input.toPlaceId;
    const inspectionId = move ? null : input.inspectionId;
    const itemIds = input.lines.map((line) => line.itemId);
    if (new Set(itemIds).size !== itemIds.length) throw new ApplicationError(400, 'STOCK_SLIP_ITEM_TWICE', 'An item is on the slip twice. Put it on one line.');
    // Numbered stickers (2026-12-15): one a piece, each once, and never on a move -- a piece is not tied to a place.
    for (const line of input.lines) {
      const pieces = line.pieces ?? [];
      if (!pieces.length) continue;
      if (move) throw new ApplicationError(400, 'STOCK_PIECES_ON_A_MOVE', 'A move between places carries no stickers.');
      if (pieces.length !== line.quantity || new Set(pieces).size !== pieces.length) throw new ApplicationError(400, 'STOCK_PIECES_DO_NOT_MATCH', 'Each sticker is one piece: scan each one once.');
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        if (await tx.stockSlip.findFirst({ where: { organizationId, requestKey: input.requestKey }, select: { id: true } })) return;
        await assertStockNotFrozen(tx, organizationId);

        const placeIds = [fromPlaceId, toPlaceId].filter((placeId): placeId is string => Boolean(placeId));
        const [items, places, levels] = await Promise.all([
          tx.stockItem.findMany({ where: { organizationId, id: { in: itemIds } }, select: { id: true, code: true, active: true } }),
          tx.stockPlace.findMany({ where: { organizationId, id: { in: placeIds }, active: true }, select: { id: true, name: true } }),
          tx.stockLevel.findMany({ where: { organizationId, itemId: { in: itemIds } }, select: { itemId: true, placeId: true, quantity: true, valueCents: true } }),
        ]);
        const itemOf = new Map(items.map((item) => [item.id, item]));
        if (itemIds.some((itemId) => !itemOf.get(itemId)?.active)) throw new ApplicationError(400, 'STOCK_ITEM_NOT_FOUND', 'One of the items is not in the inventory, or is switched off.');
        if (places.length !== new Set(placeIds).size) throw new ApplicationError(400, 'STOCK_PLACE_NOT_FOUND', 'One of the places is not in use.');

        const there = new Map(levels.filter((level) => level.placeId === fromPlaceId).map((level) => [level.itemId, level.quantity]));
        const problem = stockSlipProblem({ kind, technicianId, fromPlaceId, toPlaceId, lines: input.lines }, there, (itemId) => itemOf.get(itemId)?.code ?? 'that item');
        if (problem) throw new ApplicationError(409, 'STOCK_SLIP_NOT_READY', problem);

        let technicianName: string | null = null;
        if (technicianId) {
          const member = await tx.organizationMember.findFirst({ where: { organizationId, userProfileId: technicianId, role: UserRole.INSPECTION_TECHNICIAN }, select: { userProfile: { select: { displayName: true } } } });
          if (!member) throw new ApplicationError(400, 'STOCK_TECHNICIAN_NOT_FOUND', "That person is not one of this office's technicians.");
          technicianName = member.userProfile.displayName;
        }
        // A visit of this office, and this technician's own: materials are not put on somebody else's job.
        if (inspectionId && !(await tx.inspection.findFirst({ where: { id: inspectionId, organizationId, assignments: { some: { isCurrent: true, technicianId: technicianId! } } }, select: { id: true } })))
          throw new ApplicationError(400, 'STOCK_VISIT_NOT_FOUND', "That visit is not one of this technician's.");

        // What one costs on average now, across every place: what leaves at, and what a move carries.
        const cost = new Map<string, number>();
        for (const itemId of itemIds) {
          const held = levels.filter((level) => level.itemId === itemId);
          const quantity = held.reduce((sum, level) => sum + level.quantity, 0);
          if (quantity > 0) cost.set(itemId, Math.max(0, Math.round(held.reduce((sum, level) => sum + level.valueCents, 0) / quantity)));
          else {
            // A return with none on hand comes back at what the last of it left at.
            const last = await tx.stockMovement.findFirst({ where: { organizationId, itemId, kind: StockMovementKind.WITHDRAWAL }, orderBy: { createdAt: 'desc' }, select: { unitCostCents: true } });
            cost.set(itemId, last?.unitCostCents ?? 0);
          }
        }

        // Numbered stickers are checked before anything is written (2026-12-15), and taken with the line.
        const toPlaceName = places.find((place) => place.id === toPlaceId)?.name ?? 'the truck';
        for (const line of input.lines)
          if (line.pieces?.length)
            await checkPieces(tx, organizationId, { kind, itemId: line.itemId, itemCode: itemOf.get(line.itemId)!.code, pieces: line.pieces, technicianId, inspectionId, placeId: toPlaceId, placeName: toPlaceName });

        const day = dateOf(businessDate());
        const number = await nextDocumentCode(tx, organizationId, stockSlipSeries(kind));
        const who = { createdById: user.principalType === 'API_KEY' ? null : user.id, createdByName: user.displayName };
        const slip = await tx.stockSlip.create({
          data: { organizationId, number, kind, day, technicianId, fromPlaceId, toPlaceId, inspectionId, note: text(input.note), requestKey: input.requestKey, ...who },
          select: { id: true },
        });
        const note = technicianName ? `${number}, ${technicianName}` : number;
        const movement = (itemId: string, placeId: string, movementKind: StockMovementKind, quantity: number) =>
          tx.stockMovement.create({ data: { organizationId, itemId, placeId, kind: movementKind, quantity, unitCostCents: cost.get(itemId)!, day, note, ...who }, select: { id: true } });
        let costCents = 0;
        for (const line of input.lines) {
          const out = fromPlaceId ? await movement(line.itemId, fromPlaceId, move ? StockMovementKind.TRANSFER : StockMovementKind.WITHDRAWAL, -line.quantity) : null;
          const back = toPlaceId ? await movement(line.itemId, toPlaceId, move ? StockMovementKind.TRANSFER : StockMovementKind.RETURN, line.quantity) : null;
          const written = await tx.stockSlipLine.create({
            data: {
              organizationId,
              slipId: slip.id,
              itemId: line.itemId,
              quantity: line.quantity,
              unitCostCents: cost.get(line.itemId)!,
              movementId: (out ?? back)!.id,
              movementInId: out && back ? back.id : null,
              pieces: line.pieces ?? [],
            },
            select: { id: true },
          });
          if (line.pieces?.length)
            await takePieces(tx, organizationId, { kind, lineId: written.id, itemId: line.itemId, pieces: line.pieces, technicianId, inspectionId, placeId: toPlaceId });
          costCents += line.quantity * cost.get(line.itemId)!;
        }
        await tx.auditLog.create({
          data: { organizationId, ...auditActor(user), action: 'STOCK_SLIP_POSTED', entityType: ENTITY, entityId: slip.id, metadata: { number, kind, technician: technicianName, lines: input.lines.length, costCents } },
        });
        // A move made from a truck's ask (2026-11-24): the ask is filled by it, or neither is written.
        if (input.askId) {
          if (!move) throw new ApplicationError(400, 'TRUCK_ASK_NEEDS_A_MOVE', 'An ask from a truck is filled with a move into that truck.');
          await this.trucks.markFilled(tx, user, input.askId, slip.id, toPlaceId);
        }
      });
    } catch (error) {
      if (outOfStock(error)) throw new ApplicationError(409, 'STOCK_NOT_ENOUGH', 'Somebody has just taken some of that stock. Open the tab again to see what is there.');
      if (frozen(error)) throw FROZEN();
      if (!taken(error)) throw error;
      // The same slip, sent at the same moment by a retry: the other one posted it. Any
      // other key that clashed (its number) posted nothing, and is never answered as
      // recorded (2026-12-14).
      if (await this.prisma.stockSlip.findFirst({ where: { organizationId, requestKey: input.requestKey }, select: { id: true } })) return;
      throw new ApplicationError(409, 'STOCK_SLIP_NUMBER_TAKEN', 'That slip number is already used. Check the next number for slips in Purchasing settings, then post it again.');
    }
  }

  /**
   * Puts a wrong slip right: each of its movements is reversed, at the same
   * cost. What it brought in can be taken back out only while it is still
   * there. The slip stays, marked reversed.
   *
   * Refused (2026-12-14) for an item since deleted, whose stock would come back
   * where nobody can see or remove it; and for a withdrawal some of which has
   * already come back on a return that still stands, which would put those
   * back twice: the return is reversed first.
   */
  async reverse(user: AuthenticatedUser, slipId: string, input: ReverseStockSlipInput): Promise<StockSlipList> {
    const organizationId = user.organizationId;
    const reason = text(input.reason);
    if (!reason) throw new ApplicationError(400, 'STOCK_SLIP_REVERSAL_NEEDS_REASON', 'Say why it is being reversed.');
    try {
      await this.prisma.$transaction(async (tx) => {
        const slip = await tx.stockSlip.findFirst({
          where: { id: slipId, organizationId },
          select: {
            number: true,
            kind: true,
            reversedAt: true,
            technicianId: true,
            inspectionId: true,
            fromPlaceId: true,
            createdAt: true,
            toPlaceId: true,
            lines: {
              select: {
                id: true,
                pieces: true,
                itemId: true,
                item: { select: { code: true, deletedAt: true } },
                movement: { select: { id: true, itemId: true, placeId: true, quantity: true, unitCostCents: true, place: { select: { name: true } } } },
                movementIn: { select: { id: true, itemId: true, placeId: true, quantity: true, unitCostCents: true, place: { select: { name: true } } } },
              },
            },
          },
        });
        if (!slip) throw new ApplicationError(404, 'STOCK_SLIP_NOT_FOUND', 'That slip is not on the list.');
        if (slip.reversedAt) throw new ApplicationError(409, 'STOCK_SLIP_ALREADY_REVERSED', 'That slip has already been reversed.');
        await assertStockNotFrozen(tx, organizationId);
        const gone = slip.lines.find((line) => line.item.deletedAt);
        if (gone) throw new ApplicationError(409, 'STOCK_SLIP_ITEM_DELETED', `${gone.item.code} has been deleted, so ${slip.number} cannot be reversed: its stock would come back where nobody can see it.`);
        if (slip.kind === StockSlipKind.WITHDRAWAL && slip.technicianId) {
          const back = await tx.stockSlip.findFirst({
            where: {
              organizationId,
              kind: StockSlipKind.RETURN,
              reversedAt: null,
              technicianId: slip.technicianId,
              inspectionId: slip.inspectionId,
              toPlaceId: slip.fromPlaceId,
              createdAt: { gte: slip.createdAt },
              lines: { some: { itemId: { in: slip.lines.map((line) => line.itemId) } } },
            },
            orderBy: { createdAt: 'desc' },
            select: { number: true },
          });
          if (back) throw new ApplicationError(409, 'STOCK_SLIP_RETURNED_SINCE', `Some of ${slip.number} has already come back on ${back.number}. Reverse ${back.number} first, then ${slip.number}.`);
        }

        const who = { createdById: user.principalType === 'API_KEY' ? null : user.id, createdByName: user.displayName };
        const day = dateOf(businessDate());
        for (const line of slip.lines) {
          // What came in first, so a move's stock is checked where it now is.
          for (const original of [line.movementIn, line.movement]) {
            if (!original) continue;
            if (original.quantity > 0) {
              const level = await tx.stockLevel.findUnique({ where: { itemId_placeId: { itemId: original.itemId, placeId: original.placeId } }, select: { quantity: true } });
              const there = level?.quantity ?? 0;
              if (there < original.quantity)
                throw new ApplicationError(409, 'STOCK_NOT_ENOUGH', `Only ${there} of ${line.item.code} ${there === 1 ? 'is' : 'are'} still in ${original.place.name}, so ${original.quantity} cannot be taken back out.`);
            }
            await tx.stockMovement.create({
              data: { organizationId, itemId: original.itemId, placeId: original.placeId, kind: StockMovementKind.REVERSAL, quantity: -original.quantity, unitCostCents: original.unitCostCents, day, note: `${slip.number} reversed: ${reason}`, reversesId: original.id, ...who },
            });
          }
        }
        // Its numbered stickers (2026-12-15): a withdrawal's are in stock again; a return's are out again
        // on the withdrawal they came back from, unless taken out once more since.
        if (slip.kind === StockSlipKind.WITHDRAWAL) await tx.stockPiece.updateMany({ where: { organizationId, takenLineId: { in: slip.lines.map((line) => line.id) } }, data: { takenLineId: null } });
        if (slip.kind === StockSlipKind.RETURN)
          for (const line of slip.lines)
            for (const piece of line.pieces) {
              const before = await tx.stockSlipLine.findFirst({
                where: { organizationId, itemId: line.itemId, pieces: { has: piece }, slip: { kind: StockSlipKind.WITHDRAWAL, reversedAt: null, technicianId: slip.technicianId, inspectionId: slip.inspectionId, fromPlaceId: slip.toPlaceId } },
                orderBy: { slip: { createdAt: 'desc' } },
                select: { id: true },
              });
              if (before) await tx.stockPiece.updateMany({ where: { organizationId, itemId: line.itemId, number: piece, takenLineId: null }, data: { takenLineId: before.id } });
            }
        const marked = await tx.stockSlip.updateMany({ where: { id: slipId, organizationId, reversedAt: null }, data: { reversedAt: new Date(), reversedById: who.createdById, reversedByName: user.displayName, reverseReason: reason } });
        if (marked.count !== 1) throw new ApplicationError(409, 'STOCK_SLIP_ALREADY_REVERSED', 'That slip has already been reversed.');
        await tx.auditLog.create({ data: { organizationId, ...auditActor(user), action: 'STOCK_SLIP_REVERSED', entityType: ENTITY, entityId: slipId, metadata: { number: slip.number, reason } } });
      });
    } catch (error) {
      // Two reversals at once: the ledger lets a movement be reversed once.
      if (taken(error)) throw new ApplicationError(409, 'STOCK_SLIP_ALREADY_REVERSED', 'That slip has already been reversed.');
      if (outOfStock(error)) throw new ApplicationError(409, 'STOCK_NOT_ENOUGH', 'That stock has just been taken, so the slip cannot be reversed.');
      if (frozen(error)) throw FROZEN();
      throw error;
    }
    return this.list(user);
  }
}

interface PieceLine {
  kind: StockSlipKind;
  itemId: string;
  pieces: readonly number[];
  technicianId: string | null;
  inspectionId: string | null;
  /** Where a return goes: the truck the stickers must have left. */
  placeId: string | null;
}

/** The withdrawal a sticker brought back must have left on: this visit, this technician, the truck it goes back into. */
const takenFor = (line: PieceLine) => ({ kind: StockSlipKind.WITHDRAWAL, reversedAt: null, technicianId: line.technicianId, inspectionId: line.inspectionId, fromPlaceId: line.placeId });

/**
 * Whether the numbered stickers on a line can move (2026-12-15), said before
 * the slip is written. Taken out, each must be one the office printed for that
 * item and still in stock. Brought back, each must have been taken out for
 * that visit, by that technician, from that truck.
 */
async function checkPieces(tx: Prisma.TransactionClient, organizationId: string, line: PieceLine & { itemCode: string; placeName: string }): Promise<void> {
  const found = await tx.stockPiece.findMany({
    where: { organizationId, number: { in: [...line.pieces] } },
    select: { number: true, itemId: true, takenLineId: true, item: { select: { code: true } }, takenLine: { select: { slip: { select: { kind: true, reversedAt: true, technicianId: true, inspectionId: true, fromPlaceId: true } } } } },
  });
  for (const piece of line.pieces) {
    const one = found.find((row) => row.number === piece);
    const named = pieceCode(line.itemCode, piece);
    if (!one) throw new ApplicationError(409, 'STOCK_PIECE_NOT_FOUND', `${named} is not a sticker the office printed. Check the label.`);
    if (one.itemId !== line.itemId) throw new ApplicationError(409, 'STOCK_PIECE_OTHER_ITEM', `That sticker is ${pieceCode(one.item.code, piece)}, not ${line.itemCode}.`);
    if (line.kind === StockSlipKind.WITHDRAWAL && one.takenLineId) throw new ApplicationError(409, 'STOCK_PIECE_TAKEN', `${named} has already been taken out. Each sticker goes out once.`);
    if (line.kind === StockSlipKind.RETURN) {
      const slip = one.takenLine?.slip;
      const rule = takenFor(line);
      if (!slip || slip.kind !== rule.kind || slip.reversedAt || slip.technicianId !== rule.technicianId || slip.inspectionId !== rule.inspectionId || slip.fromPlaceId !== rule.fromPlaceId)
        throw new ApplicationError(409, 'STOCK_PIECE_NOT_TAKEN', `${named} was not taken from ${line.placeName} for this visit, so it cannot go back into it.`);
    }
  }
}

/**
 * Moves the stickers with the line just written. The update takes only those
 * still as `checkPieces` found them, so two phones scanning one sticker in the
 * same moment take it once: the second is refused and writes nothing.
 */
async function takePieces(tx: Prisma.TransactionClient, organizationId: string, line: PieceLine & { lineId: string }): Promise<void> {
  const numbers = [...line.pieces];
  const moved =
    line.kind === StockSlipKind.WITHDRAWAL
      ? await tx.stockPiece.updateMany({ where: { organizationId, itemId: line.itemId, number: { in: numbers }, takenLineId: null }, data: { takenLineId: line.lineId } })
      : await tx.stockPiece.updateMany({ where: { organizationId, itemId: line.itemId, number: { in: numbers }, takenLine: { slip: takenFor(line) } }, data: { takenLineId: null } });
  if (moved.count !== numbers.length)
    throw new ApplicationError(409, line.kind === StockSlipKind.WITHDRAWAL ? 'STOCK_PIECE_TAKEN' : 'STOCK_PIECE_NOT_TAKEN', 'One of those stickers has just been moved by somebody else. Look again.');
}
