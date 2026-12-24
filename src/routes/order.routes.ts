import { Router } from "express";
import { prisma } from "../config/prisma.js";
import type { Prisma } from "../generated/prisma/client.js";
import { requireRole, verifyToken } from "../middleware/auth.js";
import { changeOrderStatus, createOrder } from "../services/order.service.js";
import { AppError } from "../utils/AppError.js";
import { getId } from "../validation/common.js";
import {
  createOrderSchema,
  orderListSchema,
  updateDeliverySchema,
  updateStatusSchema,
} from "../validation/order.js";

export const orderRouter = Router();

orderRouter.use(verifyToken); // every order API is private

const orderDetails = {
  items: { include: { product: { select: { imageUrl: true } } } },
  payments: { orderBy: { createdAt: "desc" } },
  customer: { select: { id: true, name: true, email: true } },
  farmer: { select: { id: true, name: true } },
} satisfies Prisma.OrderInclude;

// Which orders may this user see?
function ordersVisibleTo(user: { id: string; role: string }): Prisma.OrderWhereInput {
  if (user.role === "ADMIN") return {};
  if (user.role === "CUSTOMER") return { customerId: user.id, deletedAt: null };
  // Farmers only see orders that a customer has really paid for.
  return { farmerId: user.id, payments: { some: { status: { in: ["PAID", "REFUND_DUE"] } } } };
}

orderRouter.post("/", requireRole("CUSTOMER"), async (req, res) => {
  const data = createOrderSchema.parse(req.body);
  const order = await createOrder(req.user.id, data);

  res.status(201).json({ order });
});

orderRouter.get("/", async (req, res) => {
  const { page, limit, status } = orderListSchema.parse(req.query);
  const where = { ...ordersVisibleTo(req.user), status };

  const [orders, total] = await Promise.all([
    prisma.order.findMany({
      where,
      include: orderDetails,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.order.count({ where }),
  ]);

  res.json({ orders, total, page, totalPages: Math.ceil(total / limit) });
});

orderRouter.get("/:id", async (req, res) => {
  const order = await prisma.order.findFirst({
    where: { id: getId(req.params), ...ordersVisibleTo(req.user) },
    include: orderDetails,
  });
  if (!order) throw new AppError(404, "Order not found");

  res.json({ order });
});

// The customer fixes the phone or address before paying.
orderRouter.patch("/:id", requireRole("CUSTOMER"), async (req, res) => {
  const data = updateDeliverySchema.parse(req.body);
  const result = await prisma.order.updateMany({
    where: { id: getId(req.params), customerId: req.user.id, deletedAt: null, status: "PENDING" },
    data,
  });
  if (result.count === 0) throw new AppError(409, "Only your own unpaid orders can be edited");

  res.json({ message: "Delivery details updated" });
});

orderRouter.patch("/:id/status", requireRole("CUSTOMER", "FARMER"), async (req, res) => {
  const { status } = updateStatusSchema.parse(req.body);
  await changeOrderStatus(getId(req.params), req.user, status);

  res.json({ message: `Order is now ${status.toLowerCase()}` });
});

// Removes a cancelled order from the customer's history.
// The row stays in the database because payment records depend on it.
orderRouter.delete("/:id", requireRole("CUSTOMER"), async (req, res) => {
  const result = await prisma.order.updateMany({
    where: { id: getId(req.params), customerId: req.user.id, deletedAt: null, status: "CANCELLED" },
    data: { deletedAt: new Date() },
  });
  if (result.count === 0) throw new AppError(409, "Only your own cancelled orders can be deleted");

  res.json({ message: "Order deleted" });
});
