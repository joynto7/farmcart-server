import { Router } from "express";
import { prisma } from "../config/prisma.js";
import type { Prisma } from "../generated/prisma/client.js";
import { requireRole, verifyToken } from "../middleware/auth.js";
import { AppError } from "../utils/AppError.js";
import { updateUserSchema, userListSchema } from "../validation/admin.js";
import { getId } from "../validation/common.js";

export const userRouter = Router();

userRouter.use(verifyToken, requireRole("ADMIN")); // the whole file is admin only

const safeFields = {
  id: true,
  name: true,
  email: true,
  role: true,
  isBlocked: true,
  createdAt: true,
} satisfies Prisma.UserSelect;

userRouter.get("/", async (req, res) => {
  const { page, limit, search, role } = userListSchema.parse(req.query);

  const where: Prisma.UserWhereInput = { role };
  if (search) {
    where.OR = [
      { name: { contains: search, mode: "insensitive" } },
      { email: { contains: search, mode: "insensitive" } },
    ];
  }

  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      select: safeFields,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.user.count({ where }),
  ]);

  res.json({ users, total, page, totalPages: Math.ceil(total / limit) });
});

// Change the role, or block and unblock.
userRouter.patch("/:id", async (req, res) => {
  const id = getId(req.params);
  const data = updateUserSchema.parse(req.body);

  // Otherwise the last admin could lock everyone out.
  if (id === req.user.id) throw new AppError(400, "You cannot change your own account here");

  const existingUser = await prisma.user.findUnique({ where: { id } });
  if (!existingUser) throw new AppError(404, "User not found");

  const user = await prisma.user.update({ where: { id }, data, select: safeFields });
  res.json({ user });
});
