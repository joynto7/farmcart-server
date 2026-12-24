import type { User } from "../generated/prisma/client.js";

// Lets TypeScript know that verifyToken adds "user" to the request.
declare global {
  namespace Express {
    interface Request {
      user: Pick<User, "id" | "name" | "email" | "role">;
    }
  }
}
