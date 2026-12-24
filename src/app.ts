import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import { env } from "./config/env.js";
import { errorHandler, notFound } from "./middleware/errorHandler.js";
import { securityHeaders } from "./middleware/securityHeaders.js";
import { aiRouter } from "./routes/ai.routes.js";
import { authRouter } from "./routes/auth.routes.js";
import { farmerRouter } from "./routes/farmer.routes.js";
import { orderRouter } from "./routes/order.routes.js";
import { paymentRouter } from "./routes/payment.routes.js";
import { productRouter } from "./routes/product.routes.js";
import { statsRouter } from "./routes/stats.routes.js";
import { uploadRouter } from "./routes/upload.routes.js";
import { userRouter } from "./routes/user.routes.js";

export const app = express();

app.disable("x-powered-by"); // do not tell visitors which framework this is
app.use(securityHeaders);
app.use(cors({ origin: env.CLIENT_URL, credentials: true }));
app.use(express.json()); // our own client sends JSON
app.use(express.urlencoded({ extended: false })); // SSLCommerz sends form data
app.use(cookieParser());

app.get("/", (_req, res) => {
  res.json({ message: "FarmCart API is running" });
});

app.use("/api/ai", aiRouter);
app.use("/api/auth", authRouter);
app.use("/api/products", productRouter);
app.use("/api/farmers", farmerRouter);
app.use("/api/orders", orderRouter);
app.use("/api/payments", paymentRouter);
app.use("/api/uploads", uploadRouter);
app.use("/api/users", userRouter);
app.use("/api/stats", statsRouter);

// These two must be last.
app.use(notFound);
app.use(errorHandler);
