import bcrypt from "bcrypt";
import { prisma } from "../src/config/prisma.js";
import type { Prisma } from "../src/generated/prisma/client.js";

// Creates the test users and sample products.
// Safe to run again: it updates the users and skips products that already exist.

const password = process.env.SEED_PASSWORD ?? "";
if (password.length < 8) {
  console.error("Set SEED_PASSWORD (8+ characters) in .env first");
  process.exit(1);
}

const image = (id: string) => `https://images.unsplash.com/photo-${id}?w=800&q=80&auto=format&fit=crop`;

type SeedProduct = Omit<Prisma.ProductCreateManyInput, "farmerId">;

const products: SeedProduct[] = [
  { name: "Himsagar Mango", description: "Sweet, fibre-free mangoes picked ripe from the tree.", category: "FRUITS", packSize: "2 kg", price: 320, stock: 40, imageUrl: image("1553279768-865429fa0078") },
  { name: "Ripe Bananas", description: "Naturally ripened bananas, good for breakfast and snacks.", category: "FRUITS", packSize: "12 pcs", price: 110, stock: 60, imageUrl: image("1571771894821-ce9b6c11b08e") },
  { name: "Garden Tomatoes", description: "Firm red tomatoes for salad, curry and chutney.", category: "VEGETABLES", packSize: "1 kg", price: 80, stock: 75, imageUrl: image("1592924357228-91a4daadcfea") },
  { name: "Farm Potatoes", description: "Clean, medium-sized potatoes from this season's harvest.", category: "VEGETABLES", packSize: "5 kg", price: 175, stock: 90, imageUrl: image("1518977676601-b53f82aba655") },
  { name: "Fresh Carrots", description: "Crunchy carrots, washed and packed on the harvest day.", category: "VEGETABLES", packSize: "1 kg", price: 90, stock: 45, imageUrl: image("1598170845058-32b9d6a5da37") },
  { name: "Baby Spinach", description: "Tender green spinach leaves, cut in the early morning.", category: "VEGETABLES", packSize: "500 g", price: 45, stock: 30, imageUrl: image("1576045057995-568f588f82fb") },
  { name: "White Rice", description: "Clean, stone-free rice for everyday family meals.", category: "GRAINS", packSize: "5 kg", price: 420, stock: 50, imageUrl: image("1586201375761-83865001e31c") },
  { name: "Whole Wheat Grain", description: "Sun-dried whole wheat, ready to mill into fresh flour.", category: "GRAINS", packSize: "2 kg", price: 150, stock: 35, imageUrl: image("1574323347407-f5e1ad6d020b") },
  { name: "Country Chicken Eggs", description: "Eggs from free-roaming hens, collected every day.", category: "DAIRY_EGGS", packSize: "12 pcs", price: 190, stock: 25, imageUrl: image("1582722872445-44dc5f7e3c8f") },
  { name: "Fresh Cow Milk", description: "Pure cow milk, chilled soon after milking.", category: "DAIRY_EGGS", packSize: "1 litre", price: 95, stock: 4, imageUrl: image("1550583724-b2692b85b150") },
  { name: "Raw Forest Honey", description: "Unprocessed honey with a deep, natural taste.", category: "HONEY_SPICES", packSize: "500 g", price: 550, stock: 20, imageUrl: image("1558642452-9d2a7deb7f62") },
  { name: "Mixed Dry Spices", description: "A coarse mix of farm-dried herbs, seeds and chilli.", category: "HONEY_SPICES", packSize: "200 g", price: 120, stock: 3, imageUrl: image("1615485500704-8e990f9900f7") },
];

const passwordHash = await bcrypt.hash(password, 10);

async function saveUser(name: string, email: string, role: "ADMIN" | "FARMER" | "CUSTOMER") {
  return prisma.user.upsert({
    where: { email },
    update: { passwordHash, role, isBlocked: false },
    create: { name, email, role, passwordHash },
  });
}

await saveUser("FarmCart Admin", "admin@farmcart.test", "ADMIN");
await saveUser("Nadia Customer", "customer@farmcart.test", "CUSTOMER");
const farmers = [
  await saveUser("Karim Farm", "farmer@farmcart.test", "FARMER"),
  await saveUser("Green Valley Farm", "farmer2@farmcart.test", "FARMER"),
];

// Sample farm locations. A location the farmer already chose is kept.
const places = [
  { area: "Savar, Dhaka", latitude: 23.8583, longitude: 90.2667 },
  { area: "Keraniganj, Dhaka", latitude: 23.6985, longitude: 90.3468 },
];
for (const [index, farmer] of farmers.entries()) {
  await prisma.user.updateMany({ where: { id: farmer.id, latitude: null }, data: places[index]! });
}

for (const [index, product] of products.entries()) {
  const farmerId = farmers[index % farmers.length]!.id;
  const existing = await prisma.product.findFirst({ where: { name: product.name, farmerId } });
  if (!existing) await prisma.product.create({ data: { ...product, farmerId } });
}

console.log("Seed finished: 4 users and", products.length, "products");
await prisma.$disconnect();
