import { Inject, Injectable } from '@nestjs/common';
import { MOST_PIECES_AT_ONCE, pieceCode, stockKey, type MintStockPiecesInput, type MintedStockPieces } from '@texasrenters/shared';

import { auditActor, type AuthenticatedUser } from '../common/auth';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';

/**
 * Numbered stickers (the office, 2026-12-15): printing labels asks here for a
 * number for each piece, so every sticker names one piece -- "FLT-TEST1.0042"
 * -- and a technician's scan takes out that piece, once (`StockSlipsService`).
 *
 * The numbers run across every item and are never reused: taken under a lock
 * for the office, so two printers at once never share one. A sticker printed
 * and never stuck on is harmless: it stays in stock until scanned. Nothing
 * here calls anything billed.
 */
@Injectable()
export class StockPiecesService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async mint(user: AuthenticatedUser, input: MintStockPiecesInput): Promise<MintedStockPieces> {
    const { organizationId } = user;
    const lines = input.lines.filter((line) => line.count > 0);
    const total = lines.reduce((sum, line) => sum + line.count, 0);
    if (!total) throw new ApplicationError(400, 'STOCK_PIECES_NONE', 'Say how many labels to print.');
    if (total > MOST_PIECES_AT_ONCE) throw new ApplicationError(400, 'STOCK_PIECES_TOO_MANY', `That is ${total} labels. One print holds up to ${MOST_PIECES_AT_ONCE}; print the rest after.`);
    const keys = lines.map((line) => stockKey(line.code));
    if (new Set(keys).size !== keys.length) throw new ApplicationError(400, 'STOCK_PIECES_ITEM_TWICE', 'An item is asked for twice. Put it on one line.');

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`stock-pieces:${organizationId}`}, 0))::text AS locked`;
      const items = await tx.stockItem.findMany({ where: { organizationId, codeKey: { in: keys }, active: true, deletedAt: null }, select: { id: true, code: true, codeKey: true } });
      const itemOf = new Map(items.map((item) => [item.codeKey, item]));
      const missing = lines.find((line) => !itemOf.get(stockKey(line.code)));
      if (missing) throw new ApplicationError(400, 'STOCK_ITEM_NOT_FOUND', `${missing.code} is not an item in use. Labels are printed for items switched on.`);
      const codeOf = new Map(items.map((item) => [item.id, item.code]));
      const last = await tx.stockPiece.aggregate({ where: { organizationId }, _max: { number: true } });
      let next = (last._max.number ?? 0) + 1;
      const who = { createdById: user.principalType === 'API_KEY' ? null : user.id, createdByName: user.displayName };
      const rows = lines.flatMap((line) => Array.from({ length: line.count }, () => ({ organizationId, itemId: itemOf.get(stockKey(line.code))!.id, number: next++, ...who })));
      await tx.stockPiece.createMany({ data: rows });
      await tx.auditLog.create({
        data: {
          organizationId,
          ...auditActor(user),
          action: 'STOCK_PIECES_PRINTED',
          entityType: 'StockPiece',
          entityId: organizationId,
          metadata: { from: rows[0]!.number, to: rows.at(-1)!.number, items: lines.map((line) => ({ code: itemOf.get(stockKey(line.code))!.code, count: line.count })) },
        },
      });
      return { pieces: rows.map((row) => ({ code: codeOf.get(row.itemId)!, number: row.number, label: pieceCode(codeOf.get(row.itemId)!, row.number) })) };
    });
  }
}
