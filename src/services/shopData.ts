import { prisma } from "../config/prisma.js";
import { Category } from "../generated/prisma/enums.js";

// What customers are allowed to see.
export const visibleProduct = {
  deletedAt: null,
  farmer: { role: "FARMER", isBlocked: false },
} as const;

const pack = (size: string) => size.toLowerCase().replace(/\s+/g, "");
const words = (name: string) => name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 3);

/** The middle price of other farms' similar products. No AI involved. */
export async function priceHint(farmerId: string, name: string, category: Category, packSize: string) {
  const others = await prisma.product.findMany({
    where: { ...visibleProduct, category, farmerId: { not: farmerId } },
    select: { name: true, price: true, packSize: true },
    take: 500,
  });
  const wanted = new Set(words(name));
  const prices = others
    .filter((other) => pack(other.packSize) === pack(packSize) && words(other.name).some((word) => wanted.has(word)))
    .map((other) => other.price)
    .sort((a, b) => a - b);
  if (prices.length < 2) return null;

  const middle = prices.length / 2;
  const price = Math.round((prices[Math.floor(middle)]! + prices[Math.ceil(middle) - 1]!) / 2);
  return { price, count: prices.length };
}

export type Point = { latitude: number; longitude: number };

// About 1 km of rounding. Used for both ends, and never stored or sent to the AI.
const round = (value: number) => Math.round(value * 100) / 100;

function kilometres(from: Point | undefined, to: { latitude: number | null; longitude: number | null }) {
  if (!from || to.latitude === null || to.longitude === null) return null;
  const rad = (degrees: number) => (degrees * Math.PI) / 180;
  const [lat1, lat2] = [rad(round(from.latitude)), rad(round(to.latitude))];
  const a =
    Math.sin((lat2 - lat1) / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(rad(round(to.longitude) - round(from.longitude)) / 2) ** 2;
  return Math.round(12742 * Math.asin(Math.sqrt(a)) * 10) / 10;
}

/** Public product data for the AI to read. */
export async function searchProducts(
  input: { query: string; category: string; max_price: number; farmerId: string; sort: string },
  from?: Point,
) {
  const category = Object.values(Category).find((value) => value === input.category);
  // Every word must be in the name or the description, in any order.
  const words = String(input.query ?? "").slice(0, 80).split(/\s+/).filter(Boolean).slice(0, 8);
  const where = {
    ...visibleProduct,
    stock: { gt: 0 },
    category,
    farmerId: input.farmerId || undefined,
    price: input.max_price > 0 ? { lte: input.max_price } : undefined,
    AND: words.map((word) => ({
      OR: [
        { name: { contains: word, mode: "insensitive" as const } },
        { description: { contains: word, mode: "insensitive" as const } },
      ],
    })),
  };
  const [total, products] = await Promise.all([
    prisma.product.count({ where }),
    prisma.product.findMany({
      where,
      include: { farmer: true },
      orderBy: [input.sort === "price" ? { price: "asc" as const } : { createdAt: "desc" as const }, { id: "asc" as const }],
      take: 20,
    }),
  ]);
  const found = products.map((p) => ({
    id: p.id,
    name: p.name,
    packSize: p.packSize,
    price: p.price,
    stock: p.stock,
    category: p.category,
    farmerId: p.farmerId,
    farmerName: p.farmer.name,
    distanceKm: kilometres(from, p.farmer),
    description: p.description.slice(0, 200),
  }));
  return { total, products: found };
}

export async function listFarms(from?: Point) {
  const farmers = await prisma.user.findMany({
    where: { role: "FARMER", isBlocked: false },
    include: { products: { where: { deletedAt: null, stock: { gt: 0 } }, select: { category: true } } },
    orderBy: { name: "asc" },
    take: 500,
  });
  const farms = farmers.map((f) => ({
    farmerId: f.id,
    name: f.name,
    area: f.area,
    distanceKm: kilometres(from, f),
    categories: [...new Set(f.products.map((p) => p.category))],
  }));
  // Nearest first (farms without a place last), then cut, so the nearest is never left out.
  return farms.sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity)).slice(0, 50);
}

/** The customer's own orders, newest first. No phone or address: the AI reads this. */
export async function myOrders(customerId: string) {
  return prisma.order.findMany({
    where: { customerId, deletedAt: null },
    select: {
      id: true,
      status: true,
      totalAmount: true,
      createdAt: true,
      farmer: { select: { id: true, name: true } },
      items: { select: { productId: true, name: true, packSize: true, price: true, quantity: true } },
    },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: 10,
  });
}

type Picked = { items: { productId: string; quantity: number }[] };

/** Checks the AI's picks against the database. Prices and totals come from here. */
export async function buildBaskets(picked: Picked[], budget: number | null, from?: Point) {
  const ids = picked.flatMap((basket) => basket.items.map((item) => item.productId)).slice(0, 200);
  const products = await prisma.product.findMany({
    where: { ...visibleProduct, id: { in: ids }, stock: { gt: 0 } },
    include: { farmer: true },
  });
  const byId = new Map(products.map((product) => [product.id, product]));

  const baskets = picked.map((basket) => {
    const chosen = new Map<string, number>();
    let farmer: (typeof products)[number]["farmer"] | undefined;
    for (const { productId, quantity } of basket.items) {
      const product = byId.get(productId);
      if (!product || (farmer && product.farmerId !== farmer.id)) continue;
      if (!chosen.has(productId) && chosen.size >= 30) continue;
      farmer ??= product.farmer;
      const wanted = (chosen.get(productId) ?? 0) + Math.max(1, quantity);
      chosen.set(productId, Math.min(wanted, product.stock, 100));
    }
    if (!farmer) return null;

    const items = [...chosen].map(([id, quantity]) => {
      const { farmer: owner, ...product } = byId.get(id)!;
      return { product: { ...product, farmer: { id: owner.id, name: owner.name } }, quantity };
    });
    const total = items.reduce((sum, item) => sum + item.product.price * item.quantity, 0);
    return {
      farmer: { id: farmer.id, name: farmer.name },
      distanceKm: kilometres(from, farmer),
      items,
      total,
      overBudget: budget !== null && total > budget,
    };
  });
  return baskets.filter((basket) => basket !== null).slice(0, 3);
}
