import type { Prisma } from '@prisma/client';

type Positioned = { id: string; position: number };

/** Serializes reorders within one board so concurrent drags cannot interleave positions. */
export async function lockBoard(tx: Prisma.TransactionClient, boardId: string) {
  await tx.$queryRaw`SELECT id FROM "Board" WHERE id = ${boardId} FOR UPDATE`;
}

export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

export async function renumberCards(tx: Prisma.TransactionClient, items: Positioned[]) {
  for (const [i, c] of items.entries()) {
    if (c.position !== i) await tx.card.update({ where: { id: c.id }, data: { position: i } });
  }
}

export async function renumberColumns(tx: Prisma.TransactionClient, items: Positioned[]) {
  for (const [i, c] of items.entries()) {
    if (c.position !== i) await tx.column.update({ where: { id: c.id }, data: { position: i } });
  }
}

export const activeCardsOf = (tx: Prisma.TransactionClient, columnId: string) =>
  tx.card.findMany({
    where: { columnId, archivedAt: null },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, position: true },
  });
