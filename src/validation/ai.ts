import { z } from "zod";
import { Category } from "../generated/prisma/enums.js";
import { uploadPath } from "./product.js";

export const listingSchema = z.object({
  imageUrl: z.string().regex(uploadPath, "Upload a photo first"),
});

export const priceHintSchema = z.object({
  name: z.string().trim().min(2).max(80),
  category: z.enum(Category),
  packSize: z.string().trim().min(1).max(30),
});

// What the AI must answer for a photo.
export const draftSchema = z.object({
  isProduce: z.boolean(),
  name: z.string(),
  category: z.enum(Category),
  description: z.string(),
});

const userText = z.string().trim().min(1, "Tell us what you need").max(500, "Keep it under 500 characters");
const location = z
  .object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })
  .optional();

export const askSchema = z.object({ text: userText, location });

// The browser sends the recent turns with every message; we store none of them.
const turn = z.discriminatedUnion("role", [
  z.object({ role: z.literal("user"), text: userText }),
  z.object({
    role: z.literal("assistant"),
    text: z.string().trim().min(1).max(1000),
    // What was shown, so "make it cheaper" has something to change.
    // What that answer showed, one list for each basket.
    baskets: z
      .array(z.array(z.object({ productId: z.uuid(), quantity: z.number().int().min(1).max(100) })).max(30))
      .max(3)
      .optional(),
  }),
]);

// Up to five earlier questions with their answers, then the new question.
const history = <T extends z.ZodType<{ role: "user" | "assistant" }>>(item: T) =>
  z
    .array(item)
    .min(1)
    .max(11)
    .refine(
      (turns) => turns.length % 2 === 1 && turns.every((t, i) => t.role === (i % 2 === 0 ? "user" : "assistant")),
      "Start a new chat and try again",
    );

export const chatSchema = z.object({ messages: history(turn), location });
export type ChatTurn = z.infer<typeof turn>;

const farmerTurn = z.discriminatedUnion("role", [
  z.object({ role: z.literal("user"), text: userText }),
  z.object({
    role: z.literal("assistant"),
    text: z.string().trim().min(1).max(1000),
    // What that answer offered, so "make it 95" has something to change.
    changes: z
      .array(z.object({ productId: z.uuid(), price: z.number().int().optional(), stock: z.number().int().optional() }))
      .max(5)
      .optional(),
    orderIds: z.array(z.uuid()).max(5).optional(),
  }),
]);
export const farmerChatSchema = z.object({ messages: history(farmerTurn) });
export type FarmerTurn = z.infer<typeof farmerTurn>;

// What the AI must answer to a request.
export const basketsSchema = z.object({
  message: z.string(),
  budgetTaka: z.number().int(),
  baskets: z.array(z.object({ items: z.array(z.object({ productId: z.string(), quantity: z.number().int() })) })),
});

export const chatAnswerSchema = basketsSchema.extend({
  orderIds: z.array(z.string()).default([]),
  checkout: z.boolean().default(false),
  suggestions: z.array(z.string()).default([]),
});

export const farmerAnswerSchema = z.object({
  message: z.string(),
  orderIds: z.array(z.string()).default([]),
  // A price of 0 and a stock of -1 mean "leave it as it is".
  changes: z
    .array(z.object({ productId: z.string(), price: z.number().int(), stock: z.number().int() }))
    .default([]),
  productIds: z.array(z.string()).default([]),
  sales: z.boolean().default(false),
  suggestions: z.array(z.string()).default([]),
});
