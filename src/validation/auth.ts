import { z } from "zod";
import { newPassword } from "./password.js";

const email = z.string().trim().toLowerCase().pipe(z.email("Enter a valid email").max(254, "Enter a valid email"));

export const registerSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(60),
  email,
  password: newPassword,
  // ADMIN is not in this list, so nobody can register as an admin.
  role: z.enum(["CUSTOMER", "FARMER"]).default("CUSTOMER"),
});

export const loginSchema = z.object({
  email,
  password: z.string().min(1, "Enter your password"),
});

export const googleSchema = z.object({
  credential: z.string().min(1, "Google login failed"),
});

// An empty box clears the value. A missing field leaves it unchanged.
const optional = (schema: z.ZodType<string>) =>
  z
    .union([z.literal("").transform(() => null), schema])
    .optional();

const imageLink = z.url("Enter a full link that starts with https://").startsWith("https://", "Image link must start with https://").max(500);

export const locationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  area: z.string().trim().min(2, "Enter your area and district").max(100),
  address: optional(z.string().trim().max(200)),
  showExactLocation: z.boolean().default(false),
});

export const updateProfileSchema = z.object({
  phone: optional(z.string().trim().regex(/^01\d{9}$/, "Enter an 11 digit Bangladeshi mobile number")),
  address: optional(z.string().trim().max(200)),
  photoUrl: optional(imageLink),
  coverUrl: optional(imageLink),
  about: optional(z.string().trim().max(500, "Write 500 characters or fewer")),
  name: registerSchema.shape.name,
  email,
  // Only needed when the email changes.
  currentPassword: z.string().max(72).optional(),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Enter your current password").max(72),
  newPassword,
});
