import { z } from "zod";
import { Category } from "../generated/prisma/enums.js";
import { pageFields } from "./common.js";

export const createProductSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(80),
  description: z.string().trim().min(10, "Description must be at least 10 characters").max(1000),
  category: z.enum(Category, "Choose a category"),
  packSize: z.string().trim().min(1, "Enter a pack size").max(30),
  price: z.number().int("Price must be a whole number").min(10, "Price must be at least 10 taka").max(100_000),
  stock: z.number().int("Stock must be a whole number").min(0).max(100_000),
  imageUrl: z.url({ protocol: /^https$/, error: "Image link must start with https://" }).max(500),
});

// Editing uses the same rules, but every field is optional.
export const updateProductSchema = createProductSchema.partial();

export const productListSchema = z.object({
  ...pageFields,
  search: z.string().trim().max(80).optional(),
  category: z.enum(Category).optional(),
  minPrice: z.coerce.number().int().min(0).optional(),
  maxPrice: z.coerce.number().int().min(0).optional(),
  sort: z.enum(["newest", "price_asc", "price_desc", "name"]).default("newest"),
});
