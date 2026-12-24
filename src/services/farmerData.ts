import { prisma } from "../config/prisma.js";
import type { Prisma } from "../generated/prisma/client.js";

// A farmer only sees orders that a customer has really paid for.
const paidOrder = (farmerId: string): Prisma.OrderWhereInput => ({
  farmerId,
  payments: { some: { status: { in: ["PAID", "REFUND_DUE"] } } },
});

/** No name, phone or address of the customer: the AI reads this. */
const orderFacts = {
  id: true,
  status: true,
  totalAmount: true,
  createdAt: true,
  items: { select: { productId: true, name: true, packSize: true, price: true, quantity: true } },
} satisfies Prisma.OrderSelect;

/** "2026-12-24 08:30" on a Bangladeshi clock: 6 hours ahead of UTC all year. */
export const dhakaTime = (date: Date) =>
  new Date(date.getTime() + 6 * 60 * 60 * 1000).toISOString().slice(0, 16).replace("T", " ");

/** The farmer's paid orders for the AI, the ones waiting for the farmer first. */
export async function paidOrders(farmerId: string) {
  const find = (status: Prisma.OrderWhereInput["status"], take: number) =>
    prisma.order.findMany({
      where: { ...paidOrder(farmerId), status },
      select: orderFacts,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      take,
    });
  const waiting = await find({ in: ["PAID", "APPROVED"] }, 30);
  const others = await find({ notIn: ["PAID", "APPROVED"] }, 30 - waiting.length);
  return [...waiting, ...others].map(({ createdAt, ...order }) => ({ ...order, orderedOn: dhakaTime(createdAt) }));
}

/** The orders with these ids, for the screen: with the customer's name. */
export async function ordersToShow(farmerId: string, ids: string[]) {
  const found = await prisma.order.findMany({
    where: { ...paidOrder(farmerId), id: { in: ids } },
    select: { ...orderFacts, customer: { select: { name: true } } },
  });
  return ids.flatMap((id) => {
    const order = found.find((one) => one.id === id);
    if (!order) return [];
    const { customer, ...facts } = order;
    return [{ ...facts, customerName: customer.name }];
  });
}

/** What the AI may know about the farmer's own products. */
export const productFacts = (farmerId: string) =>
  prisma.product.findMany({
    where: { farmerId, deletedAt: null },
    select: { id: true, name: true, packSize: true, price: true, stock: true, category: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: 200,
  });

/** The farmer's own products with these ids, keyed by id. */
export async function ownProducts(farmerId: string, ids: string[]) {
  const products = await prisma.product.findMany({
    where: { farmerId, deletedAt: null, id: { in: ids } },
    include: { farmer: { select: { id: true, name: true } } },
  });
  return new Map(products.map((product) => [product.id, product]));
}

export type SalesSummary = { week: number; month: number; total: number };

const DAY = 24 * 60 * 60 * 1000;

/** Money from paid orders in the last 7 days, the last 30, and ever. Refunds are not counted. */
export async function salesSummary(farmerId: string): Promise<SalesSummary> {
  const paid = async (days?: number) => {
    const where: Prisma.PaymentWhereInput = { status: "PAID", order: { farmerId } };
    if (days) where.createdAt = { gte: new Date(Date.now() - days * DAY) };
    const result = await prisma.payment.aggregate({ where, _sum: { amount: true } });
    return result._sum.amount ?? 0;
  };
  const [week, month, total] = await Promise.all([paid(7), paid(30), paid()]);
  return { week, month, total };
}
