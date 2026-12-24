import { randomUUID } from "node:crypto";
import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/AppError.js";
import { createPaymentSession, verifyPayment } from "./sslcommerz.js";

export async function startPayment(orderId: string, customerId: string): Promise<string> {
  const order = await prisma.order.findFirst({
    where: { id: orderId, customerId, deletedAt: null },
    include: { customer: true, items: { include: { product: true } } },
  });
  if (!order) throw new AppError(404, "Order not found");
  if (order.status !== "PENDING") throw new AppError(409, "This order cannot be paid");

  const missingItem = order.items.find(
    (item) => item.product.deletedAt || item.product.stock < item.quantity,
  );
  if (missingItem) throw new AppError(409, `${missingItem.name} is out of stock`);

  // Save the attempt first, so we recognise the transaction when it comes back.
  const payment = await prisma.payment.create({
    data: {
      orderId,
      amount: order.totalAmount,
      transactionId: randomUUID().replaceAll("-", "").slice(0, 30), // the gateway allows 30 characters
    },
  });

  return createPaymentSession({
    transactionId: payment.transactionId,
    amount: payment.amount,
    productNames: order.items.map((item) => item.name).join(", "),
    customer: {
      name: order.customer.name,
      email: order.customer.email,
      phone: order.phone,
      address: order.address,
    },
  });
}

class OutOfStockError extends Error {}

// Called when SSLCommerz says a payment succeeded.
// It may be called twice for one payment (browser redirect + IPN), so it must be safe to repeat.
export async function confirmPayment(validationId: string) {
  const verified = await verifyPayment(validationId);
  if (!verified) throw new AppError(400, "The payment is not valid");

  const payment = await prisma.payment.findUnique({
    where: { transactionId: verified.transactionId },
    include: { order: { include: { items: true } } },
  });
  if (!payment) throw new AppError(404, "Payment not found");
  if (verified.currency !== "BDT" || verified.amount !== payment.amount) {
    throw new AppError(400, "The paid amount does not match the order");
  }

  const { order } = payment;
  const paidData = { method: verified.method, paidAt: new Date() };

  try {
    // All steps in a transaction succeed together, or none of them happen.
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.payment.updateMany({
        where: { id: payment.id, status: { notIn: ["PAID", "REFUND_DUE"] } },
        data: { ...paidData, status: "PAID" },
      });
      if (claimed.count === 0) return; // the other call already did the work

      const updatedOrder = await tx.order.updateMany({
        where: { id: order.id, status: "PENDING" },
        data: { status: "PAID" },
      });
      if (updatedOrder.count === 0) {
        // The order was cancelled or already paid with another attempt.
        await tx.payment.update({ where: { id: payment.id }, data: { status: "REFUND_DUE" } });
        return;
      }

      for (const item of order.items) {
        // Only reduce stock if enough is left. This stops two customers
        // from both getting the last pack.
        const updatedProduct = await tx.product.updateMany({
          where: { id: item.productId, stock: { gte: item.quantity } },
          data: { stock: { decrement: item.quantity } },
        });
        if (updatedProduct.count === 0) throw new OutOfStockError();
      }
    });
  } catch (error) {
    if (!(error instanceof OutOfStockError)) throw error;

    // Someone else bought the last pack first. The transaction above was undone,
    // so we record the money as "refund due" and cancel the order.
    await prisma.$transaction([
      prisma.payment.update({
        where: { id: payment.id },
        data: { ...paidData, status: "REFUND_DUE" },
      }),
      prisma.order.updateMany({
        where: { id: order.id, status: "PENDING" },
        data: { status: "CANCELLED" },
      }),
    ]);
  }

  return prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
}

// The customer failed or cancelled on the payment page. The order stays PENDING,
// so they can try again. Returns the order id, or null for an unknown transaction.
export async function closePayment(transactionId: string, status: "FAILED" | "CANCELLED") {
  await prisma.payment.updateMany({
    where: { transactionId, status: "PENDING" },
    data: { status },
  });
  const payment = await prisma.payment.findUnique({ where: { transactionId } });
  return payment?.orderId ?? null;
}
