import { type Request, Router } from "express";
import { prisma } from "../config/prisma.js";
import type { User } from "../generated/prisma/client.js";
import { AppError } from "../utils/AppError.js";
import { readUserId } from "../utils/token.js";
import { getId } from "../validation/common.js";

// Public farm pages. Nothing here needs a login.
export const farmerRouter = Router();

const activeFarmer = { role: "FARMER", isBlocked: false } as const;

// About 1 km of rounding, so a home cannot be found from the public point.
// Distances are worked out from this point too, so they give nothing more away.
function publicPoint({ latitude, longitude, showExactLocation }: User) {
  if (latitude === null || longitude === null) return null;
  const round = (value: number) => (showExactLocation ? value : Math.round(value * 100) / 100);
  return { latitude: round(latitude), longitude: round(longitude), exact: showExactLocation };
}

// Phone and full address are for people who have paid this farmer for an order.
async function isCustomerOf(req: Request, farmerId: string) {
  const userId = readUserId(req.cookies.token);
  if (!userId) return false;
  const order = await prisma.order.findFirst({
    where: {
      farmerId,
      customerId: userId,
      customer: { isBlocked: false },
      status: { in: ["PAID", "APPROVED", "COMPLETED"] },
    },
    select: { id: true },
  });
  return order !== null;
}

// Every farm that has a location. The browser sorts them by distance,
// so a visitor's own location is never sent to us.
farmerRouter.get("/", async (_req, res) => {
  const users = await prisma.user.findMany({
    where: { ...activeFarmer, latitude: { not: null }, longitude: { not: null } },
    include: { products: { where: { deletedAt: null }, select: { category: true } } },
    orderBy: { name: "asc" },
    take: 200,
  });

  res.json({
    farmers: users.map((user) => ({
      id: user.id,
      name: user.name,
      area: user.area,
      photoUrl: user.photoUrl,
      location: publicPoint(user),
      categories: [...new Set(user.products.map((product) => product.category))],
      productCount: user.products.length,
    })),
  });
});

farmerRouter.get("/:id", async (req, res) => {
  const id = getId(req.params);
  const user = await prisma.user.findFirst({
    where: { id, ...activeFarmer },
    include: {
      products: {
        where: { deletedAt: null },
        include: { farmer: { select: { id: true, name: true } } },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        take: 50,
      },
    },
  });
  if (!user) throw new AppError(404, "Farm not found");

  const contact = (await isCustomerOf(req, id)) ? { phone: user.phone, address: user.address } : null;

  res.json({
    farmer: {
      id: user.id,
      name: user.name,
      area: user.area,
      about: user.about,
      photoUrl: user.photoUrl,
      coverUrl: user.coverUrl,
      createdAt: user.createdAt,
      location: publicPoint(user),
      contact,
      products: user.products,
    },
  });
});
