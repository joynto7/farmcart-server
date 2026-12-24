import { prisma } from "../config/prisma.js";
import type { OrderStatus, Role } from "../generated/prisma/client.js";
import { AppError } from "../utils/AppError.js";

type NewOrder = {
  phone: string;
  address: string;
  items: { productId: string; quantity: number }[];
};

export async function createOrder(customerId: string, data: NewOrder) {
  const products = await prisma.product.findMany({
    where: {
      id: { in: data.items.map((item) => item.productId) },
      deletedAt: null,
      farmer: { role: "FARMER", isBlocked: false },
    },
  });

  const [firstProduct] = products;
  if (!firstProduct || products.length !== data.items.length) {
    throw new AppError(400, "A product in your cart is no longer available");
  }
  if (products.some((product) => product.farmerId !== firstProduct.farmerId)) {
    throw new AppError(400, "One order can only have products from one farmer");
  }

  // Build the order lines from our own data, not from what the browser sent.
  const orderItems = products.map((product) => {
    const { quantity } = data.items.find((item) => item.productId === product.id)!;
    if (product.stock < quantity) {
      throw new AppError(409, `Only ${product.stock} packs of ${product.name} are left`);
    }
    return {
      productId: product.id,
      name: product.name,
      packSize: product.packSize,
      price: product.price,
      quantity,
    };
  });
  const totalAmount = orderItems.reduce((sum, item) => sum + item.price * item.quantity, 0);

  return prisma.order.create({
    data: {
      customerId,
      farmerId: firstProduct.farmerId,
      phone: data.phone,
      address: data.address,
      totalAmount,
      items: { create: orderItems },
    },
  });
}

// Who may move an order from one status to the next.
// PENDING -> PAID is missing on purpose: only a verified payment does that.
const allowedChanges: { role: Role; from: OrderStatus; to: OrderStatus }[] = [
  { role: "CUSTOMER", from: "PENDING", to: "CANCELLED" },
  { role: "FARMER", from: "PAID", to: "APPROVED" },
  { role: "FARMER", from: "PAID", to: "CANCELLED" },
  { role: "FARMER", from: "APPROVED", to: "COMPLETED" },
];

export async function changeOrderStatus(
  orderId: string,
  user: { id: string; role: Role },
  newStatus: OrderStatus,
) {
  const order = await prisma.order.findUnique({ where: { id: orderId }, include: { items: true } });
  if (!order) throw new AppError(404, "Order not found");

  const ownerId = user.role === "FARMER" ? order.farmerId : order.customerId;
  if (ownerId !== user.id) throw new AppError(403, "This is not your order");

  const isAllowed = allowedChanges.some(
    (change) => change.role === user.role && change.from === order.status && change.to === newStatus,
  );
  if (!isAllowed) {
    throw new AppError(409, `You cannot change this order from ${order.status} to ${newStatus}`);
  }

  await prisma.$transaction(async (tx) => {
    // "status: order.status" makes sure nobody changed the order since we read it.
    const result = await tx.order.updateMany({
      where: { id: orderId, status: order.status },
      data: { status: newStatus },
    });
    if (result.count === 0) throw new AppError(409, "The order just changed. Please reload");

    // A paid order was cancelled: put the packs back and mark the money for refund.
    if (order.status === "PAID" && newStatus === "CANCELLED") {
      for (const item of order.items) {
        await tx.product.update({
          where: { id: item.productId },
          data: { stock: { increment: item.quantity } },
        });
      }
      await tx.payment.updateMany({
        where: { orderId, status: "PAID" },
        data: { status: "REFUND_DUE" },
      });
    }
  });
}
