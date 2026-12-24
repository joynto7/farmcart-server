import { z } from "zod";

const idSchema = z.object({ id: z.uuid("Invalid id") });

// Reads and checks the :id part of a URL.
export function getId(params: unknown): string {
  return idSchema.parse(params).id;
}

// Used by every list that has pages.
export const pageFields = {
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
};

export const pageSchema = z.object(pageFields);
