import { Router, type Response } from "express";
import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import { requireRole, verifyToken } from "../middleware/auth.js";
import { closePayment, confirmPayment, startPayment } from "../services/payment.service.js";
import { getId } from "../validation/common.js";
import { paymentListSchema } from "../validation/admin.js";

export const paymentRouter = Router();

// Sends the browser back to the order page in the Next.js app.
// 303 tells the browser to use GET, because SSLCommerz arrived here with POST.
function redirectToOrder(res: Response, orderId: string | null, result: string) {
  const path = orderId ? `/${orderId}` : "";
  res.redirect(303, `${env.CLIENT_URL}/dashboard/customer/orders${path}?payment=${result}`);
}

// Customer clicks "Pay now". We answer with the address of the payment page.
paymentRouter.post("/orders/:id", verifyToken, requireRole("CUSTOMER"), async (req, res) => {
  const url = await startPayment(getId(req.params), req.user.id);
  res.json({ url });
});

// SSLCommerz calls the next four routes, so they have no login cookie.
// That is safe: confirmPayment asks SSLCommerz itself before it changes anything.

paymentRouter.post("/success", async (req, res) => {
  try {
    const payment = await confirmPayment(String(req.body?.val_id ?? ""));
    redirectToOrder(res, payment.orderId, payment.status === "PAID" ? "success" : "refund");
  } catch (error) {
    console.error("Payment could not be confirmed:", error);
    redirectToOrder(res, null, "error");
  }
});

paymentRouter.post("/fail", async (req, res) => {
  const orderId = await closePayment(String(req.body?.tran_id ?? ""), "FAILED");
  redirectToOrder(res, orderId, "failed");
});

paymentRouter.post("/cancel", async (req, res) => {
  const orderId = await closePayment(String(req.body?.tran_id ?? ""), "CANCELLED");
  redirectToOrder(res, orderId, "cancelled");
});

// IPN: a server-to-server message. It confirms the order
// even if the customer closes the browser after paying.
paymentRouter.post("/ipn", async (req, res) => {
  if (req.body?.val_id) await confirmPayment(String(req.body.val_id));
  res.json({ message: "Received" });
});

paymentRouter.get("/", verifyToken, requireRole("ADMIN"), async (req, res) => {
  const { page, limit, status } = paymentListSchema.parse(req.query);
  const where = { status };

  const [payments, total] = await Promise.all([
    prisma.payment.findMany({
      where,
      include: {
        order: {
          select: {
            id: true,
            status: true,
            customer: { select: { name: true, email: true } },
            farmer: { select: { name: true } },
          },
        },
      },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.payment.count({ where }),
  ]);

  res.json({ payments, total, page, totalPages: Math.ceil(total / limit) });
});
