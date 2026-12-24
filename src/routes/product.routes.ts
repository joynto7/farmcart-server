import { Router } from "express";
import { prisma } from "../config/prisma.js";
import type { Prisma } from "../generated/prisma/client.js";
import { requireRole, verifyToken } from "../middleware/auth.js";
import { AppError } from "../utils/AppError.js";
import { getId, pageSchema } from "../validation/common.js";
import {
  createProductSchema,
  expectedSchema,
  productListSchema,
  updateProductSchema,
} from "../validation/product.js";

export const productRouter = Router();

// Customers only see products that are not deleted and whose farmer is active.
const visibleProduct = {
  deletedAt: null,
  farmer: { role: "FARMER", isBlocked: false },
} satisfies Prisma.ProductWhereInput;

const withFarmer = {
  farmer: { select: { id: true, name: true } },
} satisfies Prisma.ProductInclude;

const sortOptions = {
  newest: { createdAt: "desc" },
  price_asc: { price: "asc" },
  price_desc: { price: "desc" },
  name: { name: "asc" },
} satisfies Record<string, Prisma.ProductOrderByWithRelationInput>;

// Public list: search, filter, sort and pagination all happen in the database.
productRouter.get("/", async (req, res) => {
  const query = productListSchema.parse(req.query);

  const where: Prisma.ProductWhereInput = {
    ...visibleProduct,
    category: query.category && { in: query.category },
    farmerId: query.farmerId && { in: query.farmerId },
    stock: query.stock && (query.stock === "in" ? { gt: 0 } : 0),
    price: { gte: query.minPrice, lte: query.maxPrice },
  };
  if (query.search) {
    where.OR = [
      { name: { contains: query.search, mode: "insensitive" } },
      { description: { contains: query.search, mode: "insensitive" } },
    ];
  }

  const [products, total] = await Promise.all([
    prisma.product.findMany({
      where,
      include: withFarmer,
      // The id breaks ties, so a product never appears on two pages.
      orderBy: [sortOptions[query.sort], { id: "asc" }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.product.count({ where }),
  ]);

  res.json({ products, total, page: query.page, totalPages: Math.ceil(total / query.limit) });
});

// Must come before "/:id", or Express would read "mine" as an id.
productRouter.get("/mine", verifyToken, requireRole("FARMER"), async (req, res) => {
  const { page, limit } = pageSchema.parse(req.query);
  const where = { farmerId: req.user.id, deletedAt: null };

  const [products, total] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.product.count({ where }),
  ]);

  res.json({ products, total, page, totalPages: Math.ceil(total / limit) });
});

productRouter.get("/:id", async (req, res) => {
  const product = await prisma.product.findFirst({
    where: { id: getId(req.params), ...visibleProduct },
    include: withFarmer,
  });
  if (!product) throw new AppError(404, "Product not found");

  res.json({ product });
});

productRouter.post("/", verifyToken, requireRole("FARMER"), async (req, res) => {
  const data = createProductSchema.parse(req.body);
  // The owner comes from the token, never from the request body.
  const product = await prisma.product.create({ data: { ...data, farmerId: req.user.id } });

  res.status(201).json({ product });
});

// Ownership check used by edit and delete.
async function findOwnProduct(productId: string, farmerId: string) {
  const product = await prisma.product.findFirst({ where: { id: productId, deletedAt: null } });
  if (!product) throw new AppError(404, "Product not found");
  if (product.farmerId !== farmerId) throw new AppError(403, "This is not your product");
  return product;
}

productRouter.patch("/:id", verifyToken, requireRole("FARMER"), async (req, res) => {
  const data = updateProductSchema.parse(req.body);
  const { expected } = expectedSchema.parse(req.body);
  const { id } = await findOwnProduct(getId(req.params), req.user.id);
  // One statement, so a sale that lands now cannot be written over.
  const product = expected
    ? (await prisma.product.updateManyAndReturn({ where: { id, ...expected }, data }))[0]
    : await prisma.product.update({ where: { id }, data });
  if (!product) throw new AppError(409, "This product has changed. Check it and try again");

  res.json({ product });
});

// Soft delete: the product disappears from the shop, but old orders keep working.
productRouter.delete("/:id", verifyToken, requireRole("FARMER"), async (req, res) => {
  const { id } = await findOwnProduct(getId(req.params), req.user.id);
  await prisma.product.update({ where: { id }, data: { deletedAt: new Date() } });

  res.json({ message: "Product deleted" });
});
