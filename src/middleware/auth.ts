import type { NextFunction, Request, Response } from "express";
import { prisma } from "../config/prisma.js";
import type { Role } from "../generated/prisma/client.js";
import { AppError } from "../utils/AppError.js";
import { readUserId } from "../utils/token.js";

// Step 1: who are you? Runs on every private API.
export async function verifyToken(req: Request, _res: Response, next: NextFunction) {
  const userId = readUserId(req.cookies.token);
  if (!userId) throw new AppError(401, "Please log in first");

  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new AppError(401, "Please log in first");
  if (user.isBlocked) throw new AppError(403, "Your account is blocked");

  req.user = { id: user.id, name: user.name, email: user.email, role: user.role };
  next();
}

// Step 2: are you allowed here? Always used after verifyToken.
// Example: router.get("/users", verifyToken, requireRole("ADMIN"), handler)
export function requireRole(...allowedRoles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!allowedRoles.includes(req.user.role)) {
      throw new AppError(403, "You do not have permission to do this");
    }
    next();
  };
}
