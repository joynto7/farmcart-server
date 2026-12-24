import { Router } from "express";
import { prisma } from "../config/prisma.js";
import type { Prisma } from "../generated/prisma/client.js";
import { requireRole, verifyToken } from "../middleware/auth.js";
import { salesSummary } from "../services/farmerData.js";

export const statsRouter = Router();

statsRouter.use(verifyToken);

// Counts orders by status. Example: { PENDING: 2, PAID: 1 }
async function countOrdersByStatus(where: Prisma.OrderWhereInput) {
  const groups = await prisma.order.groupBy({ by: ["status"], where, _count: true });
  return Object.fromEntries(groups.map((group) => [group.status, group._count]));
}

// Adds up verified payments. Money that must be refunded is not counted.
async function sumPaid(where: Prisma.OrderWhereInput) {
  const result = await prisma.payment.aggregate({
    where: { status: "PAID", order: where },
    _sum: { amount: true },
  });
  return result._sum.amount ?? 0;
}

statsRouter.get("/customer", requireRole("CUSTOMER"), async (req, res) => {
  const where = { customerId: req.user.id, deletedAt: null };
  const [ordersByStatus, totalSpent] = await Promise.all([
    countOrdersByStatus(where),
    sumPaid({ customerId: req.user.id }),
  ]);
  res.json({ ordersByStatus, totalSpent });
});

statsRouter.get("/farmer", requireRole("FARMER"), async (req, res) => {
  const farmerId = req.user.id;
  const [ordersByStatus, sales, products, lowStock] = await Promise.all([
    // Same rule as the farmer's order list: only orders that were paid.
    countOrdersByStatus({
      farmerId,
      payments: { some: { status: { in: ["PAID", "REFUND_DUE"] } } },
    }),
    salesSummary(farmerId),
    prisma.product.count({ where: { farmerId, deletedAt: null } }),
    prisma.product.findMany({
      where: { farmerId, deletedAt: null, stock: { lte: 5 } },
      select: { id: true, name: true, stock: true },
      orderBy: { stock: "asc" },
      take: 5,
    }),
  ]);
  res.json({ ordersByStatus, totalEarned: sales.total, soldThisWeek: sales.week, products, lowStock });
});

statsRouter.get("/admin", requireRole("ADMIN"), async (_req, res) => {
  const [ordersByStatus, totalSales, userGroups, products, refundsDue] = await Promise.all([
    countOrdersByStatus({}),
    sumPaid({}),
    prisma.user.groupBy({ by: ["role"], _count: true }),
    prisma.product.count({ where: { deletedAt: null } }),
    prisma.payment.count({ where: { status: "REFUND_DUE" } }),
  ]);
  const usersByRole = Object.fromEntries(userGroups.map((group) => [group.role, group._count]));
  res.json({ ordersByStatus, totalSales, usersByRole, products, refundsDue });
});
