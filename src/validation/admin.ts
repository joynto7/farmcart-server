import { z } from "zod";
import { PaymentStatus, Role } from "../generated/prisma/enums.js";
import { pageFields } from "./common.js";

export const userListSchema = z.object({
  ...pageFields,
  search: z.string().trim().max(80).optional(),
  role: z.enum(Role).optional(),
});

export const updateUserSchema = z
  .object({
    role: z.enum(Role).optional(),
    isBlocked: z.boolean().optional(),
  })
  .refine((data) => data.role !== undefined || data.isBlocked !== undefined, "Nothing to update");

export const paymentListSchema = z.object({
  ...pageFields,
  status: z.enum(PaymentStatus).optional(),
});
