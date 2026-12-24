import { z } from "zod";
import { OrderStatus } from "../generated/prisma/enums.js";
import { pageFields } from "./common.js";

const deliveryFields = {
  phone: z.string().trim().regex(/^01[3-9]\d{8}$/, "Enter an 11 digit Bangladeshi mobile number"),
  address: z.string().trim().min(10, "Enter your full address").max(200),
};

export const createOrderSchema = z.object({
  ...deliveryFields,
  // Only ids and quantities. The price always comes from the database.
  items: z
    .array(
      z.object({
        productId: z.uuid(),
        quantity: z.number().int().min(1).max(100),
      }),
    )
    .min(1, "Your cart is empty")
    .max(30)
    .refine(
      (items) => new Set(items.map((item) => item.productId)).size === items.length,
      "The same product is in the cart twice",
    ),
});

export const updateDeliverySchema = z.object(deliveryFields);

export const updateStatusSchema = z.object({
  status: z.enum(["APPROVED", "COMPLETED", "CANCELLED"]),
});

export const orderListSchema = z.object({
  ...pageFields,
  status: z.enum(OrderStatus).optional(),
});
