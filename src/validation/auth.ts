import { z } from "zod";

const email = z.string().trim().toLowerCase().pipe(z.email("Enter a valid email"));

export const registerSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(60),
  email,
  // bcrypt only uses the first 72 characters
  password: z.string().min(8, "Password must be at least 8 characters").max(72),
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
