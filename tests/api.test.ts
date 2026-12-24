// Runs the real API against a test database, with a fake payment gateway.
// Usage: TEST_DATABASE_URL=postgresql://... npm test
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

const testDatabase = process.env.TEST_DATABASE_URL;
if (!testDatabase) throw new Error("Set TEST_DATABASE_URL to an empty test database");

const GATEWAY_PORT = 4999;
process.env.DATABASE_URL = testDatabase;
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "test-secret-test-secret-test-secret";
process.env.CLIENT_URL = "http://client.test";
process.env.SERVER_URL = "http://server.test";
process.env.GOOGLE_CLIENT_ID = "test-client-id";
process.env.SSLCOMMERZ_STORE_ID = "store";
process.env.SSLCOMMERZ_STORE_PASSWORD = "secret";
process.env.SSLCOMMERZ_BASE_URL = `http://127.0.0.1:${GATEWAY_PORT}`;

// Imported after the settings above, because env.ts reads them on import.
const { app } = await import("../src/app.js");
const { prisma } = await import("../src/config/prisma.js");

// ---------- Fake SSLCommerz ----------
let lastTransactionId = "";
const validPayments = new Map<string, { tran_id: string; amount: string }>();
const gateway = createServer(async (req, res) => {
  const url = new URL(req.url!, "http://gateway");
  if (req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    lastTransactionId = new URLSearchParams(body).get("tran_id")!;
    res.end(JSON.stringify({ status: "SUCCESS", GatewayPageURL: "http://gateway/pay" }));
    return;
  }
  const payment = validPayments.get(url.searchParams.get("val_id")!);
  res.end(JSON.stringify(payment
    ? { status: "VALID", ...payment, currency_type: "BDT", currency_amount: payment.amount, card_type: "TEST" }
    : { status: "INVALID_TRANSACTION" }));
});

// ---------- Helpers ----------
let server: Server;
let baseUrl = "";
const cookies: Record<string, string> = {};
const ids: Record<string, string> = {};

async function call(who: string, method: string, path: string, body?: unknown) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: { "Content-Type": "application/json", Cookie: cookies[who] ?? "" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const cookie = response.headers.get("set-cookie");
  return { status: response.status, data: await response.json(), cookie };
}

async function register(who: string, role: string) {
  const reply = await call("", "POST", "/api/auth/register", {
    name: who, email: `${who}@example.com`, password: "password123", role,
  });
  cookies[who] = reply.cookie!.split(";")[0]!;
  ids[who] = reply.data.user.id;
  return reply;
}

const newProduct = (changes = {}) => ({
  name: "Test Mango", description: "A mango used in tests", category: "FRUITS",
  packSize: "1 kg", price: 100, stock: 5, imageUrl: "https://example.com/mango.jpg", ...changes,
});
const delivery = { phone: "01712345678", address: "House 1, Road 2, Dhaka" };

async function makeProduct(who = "farmer", changes = {}) {
  return (await call(who, "POST", "/api/products", newProduct(changes))).data.product;
}
async function makeOrder(productId: string, quantity = 1, who = "customer") {
  const reply = await call(who, "POST", "/api/orders", { ...delivery, items: [{ productId, quantity }] });
  return reply.data.order;
}
// Opens a payment and tells the fake gateway that it was paid. Returns the validation id.
async function payAtGateway(orderId: string, amount: number, who = "customer") {
  const reply = await call(who, "POST", `/api/payments/orders/${orderId}`);
  assert.equal(reply.status, 200);
  const validationId = `val-${lastTransactionId}`;
  validPayments.set(validationId, { tran_id: lastTransactionId, amount: `${amount}.00` });
  return validationId;
}
async function callback(name: string, fields: Record<string, string>) {
  const response = await fetch(`${baseUrl}/api/payments/${name}`, {
    method: "POST", body: new URLSearchParams(fields), redirect: "manual",
  });
  return { status: response.status, location: response.headers.get("location") };
}
const getOrder = async (id: string, who = "customer") => (await call(who, "GET", `/api/orders/${id}`)).data.order;
const getStock = async (id: string) => (await prisma.product.findUniqueOrThrow({ where: { id } })).stock;

before(async () => {
  // Safety check, because the next lines empty the database.
  assert.match(new URL(testDatabase).pathname, /test/, "The database name must contain 'test'");
  await prisma.payment.deleteMany();
  await prisma.orderItem.deleteMany();
  await prisma.order.deleteMany();
  await prisma.product.deleteMany();
  await prisma.user.deleteMany();
  await new Promise<void>((done) => gateway.listen(GATEWAY_PORT, "127.0.0.1", done));
  await new Promise<void>((done) => { server = app.listen(0, "127.0.0.1", () => done()); });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await register("customer", "CUSTOMER");
  await register("customer2", "CUSTOMER");
  await register("farmer", "FARMER");
  await register("farmer2", "FARMER");
  await register("admin", "CUSTOMER");
  await prisma.user.update({ where: { id: ids.admin }, data: { role: "ADMIN" } });
});

after(async () => {
  server.close();
  gateway.close();
  await prisma.$disconnect();
});

// ---------- Auth ----------
test("register sets an httpOnly cookie and never returns the hash", async () => {
  const reply = await register("temp", "CUSTOMER");
  assert.equal(reply.status, 201);
  assert.match(reply.cookie!, /HttpOnly/);
  assert.match(reply.cookie!, /SameSite=Lax/);
  assert.equal(reply.data.user.passwordHash, undefined);
});
test("nobody can register as admin", async () => {
  const reply = await call("", "POST", "/api/auth/register", {
    name: "Bad", email: "bad@example.com", password: "password123", role: "ADMIN",
  });
  assert.equal(reply.status, 400);
});
test("the same email cannot register twice", async () => {
  const reply = await call("", "POST", "/api/auth/register", {
    name: "Again", email: "CUSTOMER@example.com", password: "password123",
  });
  assert.equal(reply.status, 409);
});
test("login works, and a wrong password does not", async () => {
  const body = { email: "customer@example.com", password: "password123" };
  assert.equal((await call("", "POST", "/api/auth/login", body)).status, 200);
  assert.equal((await call("", "POST", "/api/auth/login", { ...body, password: "wrong" })).status, 401);
});
test("a fake Google credential is refused", async () => {
  assert.equal((await call("", "POST", "/api/auth/google", { credential: "a.b.c" })).status, 401);
});
test("private APIs need a valid token", async () => {
  cookies.fake = "token=not.a.token";
  assert.equal((await call("", "GET", "/api/auth/me")).status, 401);
  assert.equal((await call("fake", "GET", "/api/orders")).status, 401);
  assert.equal((await call("customer", "GET", "/api/auth/me")).data.user.role, "CUSTOMER");
});
test("role middleware blocks other roles even with a valid token", async () => {
  assert.equal((await call("customer", "GET", "/api/users")).status, 403);
  assert.equal((await call("farmer", "GET", "/api/payments")).status, 403);
  assert.equal((await call("customer", "POST", "/api/products", newProduct())).status, 403);
  assert.equal((await call("farmer", "GET", "/api/stats/admin")).status, 403);
});

// ---------- Products ----------
test("product input is validated on the server", async () => {
  for (const bad of [{ price: -5 }, { stock: 1.5 }, { category: "CARS" }, { imageUrl: "javascript:alert(1)" }]) {
    assert.equal((await call("farmer", "POST", "/api/products", newProduct(bad))).status, 400);
  }
});
test("a farmer can edit and delete only their own product", async () => {
  const { id } = await makeProduct();
  assert.equal((await call("farmer2", "PATCH", `/api/products/${id}`, { price: 1000 })).status, 403);
  assert.equal((await call("farmer2", "DELETE", `/api/products/${id}`)).status, 403);
  // farmerId in the body is ignored
  const edited = await call("farmer", "PATCH", `/api/products/${id}`, { price: 150, farmerId: ids.farmer2 });
  assert.equal(edited.data.product.price, 150);
  assert.equal(edited.data.product.farmerId, ids.farmer);
  assert.equal((await call("farmer", "DELETE", `/api/products/${id}`)).status, 200);
  assert.equal((await call("", "GET", `/api/products/${id}`)).status, 404);
});
test("search, filter, sort and pagination work together", async () => {
  await makeProduct("farmer", { name: "Zebra Rice A", category: "GRAINS", price: 300 });
  await makeProduct("farmer", { name: "Zebra Rice B", category: "GRAINS", price: 100 });
  await makeProduct("farmer", { name: "Zebra Rice C", category: "GRAINS", price: 200 });
  await makeProduct("farmer", { name: "Zebra Fruit", category: "FRUITS", price: 100 });
  const path = "/api/products?search=zebra&category=GRAINS&sort=price_asc&limit=2";
  const first = (await call("", "GET", path)).data;
  assert.deepEqual(first.products.map((p: { price: number }) => p.price), [100, 200]);
  assert.equal(first.total, 3);
  assert.equal(first.totalPages, 2);
  assert.equal((await call("", "GET", `${path}&page=2`)).data.products[0].price, 300);
  assert.equal((await call("", "GET", "/api/products?search=zebra&minPrice=150&maxPrice=250")).data.total, 1);
  assert.equal((await call("", "GET", "/api/products?sort=wrong")).status, 400);
});
test("a bad id gives 400 and an unknown route gives 404", async () => {
  assert.equal((await call("", "GET", "/api/products/abc")).status, 400);
  assert.equal((await call("", "GET", "/api/nothing")).status, 404);
});

// ---------- Orders ----------
test("the server calculates the price and ignores the browser's price", async () => {
  const product = await makeProduct();
  const reply = await call("customer", "POST", "/api/orders", {
    ...delivery, totalAmount: 1, items: [{ productId: product.id, quantity: 3, price: 1 }],
  });
  assert.equal(reply.status, 201);
  assert.equal(reply.data.order.totalAmount, 300);
  assert.equal(await getStock(product.id), 5, "stock must not change before payment");
});
test("one order can only have one farmer", async () => {
  const a = await makeProduct("farmer");
  const b = await makeProduct("farmer2");
  const items = [a, b].map((p) => ({ productId: p.id, quantity: 1 }));
  assert.equal((await call("customer", "POST", "/api/orders", { ...delivery, items })).status, 400);
});
test("you cannot order more than the stock, or a duplicate line", async () => {
  const { id } = await makeProduct();
  const line = { productId: id, quantity: 1 };
  assert.equal((await call("customer", "POST", "/api/orders", { ...delivery, items: [{ ...line, quantity: 6 }] })).status, 409);
  assert.equal((await call("customer", "POST", "/api/orders", { ...delivery, items: [line, line] })).status, 400);
});
test("other customers cannot see, edit or pay for an order", async () => {
  const order = await makeOrder((await makeProduct()).id);
  assert.equal((await call("customer2", "GET", `/api/orders/${order.id}`)).status, 404);
  assert.equal((await call("customer2", "PATCH", `/api/orders/${order.id}`, delivery)).status, 409);
  assert.equal((await call("customer2", "PATCH", `/api/orders/${order.id}/status`, { status: "CANCELLED" })).status, 403);
  assert.equal((await call("customer2", "POST", `/api/payments/orders/${order.id}`)).status, 404);
  assert.equal((await call("farmer", "GET", `/api/orders/${order.id}`)).status, 404, "farmer sees it only after payment");
});
test("customer can edit delivery, cancel, then delete an unpaid order", async () => {
  const order = await makeOrder((await makeProduct()).id);
  assert.equal((await call("customer", "DELETE", `/api/orders/${order.id}`)).status, 409);
  const changed = { ...delivery, address: "House 9, Road 9, Chattogram" };
  assert.equal((await call("customer", "PATCH", `/api/orders/${order.id}`, changed)).status, 200);
  assert.equal((await getOrder(order.id)).address, changed.address);
  assert.equal((await call("customer", "PATCH", `/api/orders/${order.id}/status`, { status: "CANCELLED" })).status, 200);
  assert.equal((await call("customer", "DELETE", `/api/orders/${order.id}`)).status, 200);
  assert.equal((await call("customer", "GET", `/api/orders/${order.id}`)).status, 404);
});

// ---------- Payments ----------
test("full flow: pay, approve, complete, and stock drops once", async () => {
  const product = await makeProduct();
  const order = await makeOrder(product.id, 2);
  const val_id = await payAtGateway(order.id, 200);
  // Redirect and IPN arrive at the same moment
  const [redirect] = await Promise.all([callback("success", { val_id }), callback("ipn", { val_id })]);
  assert.equal(redirect.status, 303);
  assert.equal(redirect.location, `http://client.test/dashboard/customer/orders/${order.id}?payment=success`);
  assert.equal((await getOrder(order.id)).status, "PAID");
  assert.equal(await getStock(product.id), 3);

  const setStatus = (who: string, status: string) => call(who, "PATCH", `/api/orders/${order.id}/status`, { status });
  assert.equal((await setStatus("farmer", "COMPLETED")).status, 409, "cannot skip APPROVED");
  assert.equal((await setStatus("customer", "APPROVED")).status, 409);
  assert.equal((await setStatus("farmer2", "APPROVED")).status, 403);
  assert.equal((await setStatus("farmer", "APPROVED")).status, 200);
  assert.equal((await setStatus("farmer", "COMPLETED")).status, 200);
});
test("a fake success callback does not confirm an order", async () => {
  const order = await makeOrder((await makeProduct()).id);
  await call("customer", "POST", `/api/payments/orders/${order.id}`);
  const reply = await callback("success", { val_id: "made-up", tran_id: lastTransactionId, status: "VALID" });
  assert.match(reply.location!, /payment=error/);
  assert.equal((await getOrder(order.id)).status, "PENDING");
});
test("a wrong amount does not confirm an order", async () => {
  const order = await makeOrder((await makeProduct()).id);
  await callback("success", { val_id: await payAtGateway(order.id, 10) });
  assert.equal((await getOrder(order.id)).status, "PENDING");
});
test("after a failed payment the customer can try again", async () => {
  const order = await makeOrder((await makeProduct()).id);
  await call("customer", "POST", `/api/payments/orders/${order.id}`);
  const failed = await callback("fail", { tran_id: lastTransactionId });
  assert.match(failed.location!, new RegExp(`${order.id}\\?payment=failed`));
  await callback("success", { val_id: await payAtGateway(order.id, 100) });
  const paidOrder = await getOrder(order.id);
  assert.equal(paidOrder.status, "PAID");
  assert.deepEqual(paidOrder.payments.map((p: { status: string }) => p.status), ["PAID", "FAILED"]);
});
test("two customers cannot both buy the last pack", async () => {
  const product = await makeProduct("farmer", { stock: 1 });
  const a = await makeOrder(product.id, 1, "customer");
  const b = await makeOrder(product.id, 1, "customer2");
  const valA = await payAtGateway(a.id, 100, "customer");
  const valB = await payAtGateway(b.id, 100, "customer2");
  await Promise.all([callback("success", { val_id: valA }), callback("success", { val_id: valB })]);
  const results = [await getOrder(a.id, "customer"), await getOrder(b.id, "customer2")];
  assert.deepEqual(results.map((o) => o.status).sort(), ["CANCELLED", "PAID"]);
  assert.deepEqual(results.map((o) => o.payments[0].status).sort(), ["PAID", "REFUND_DUE"]);
  assert.equal(await getStock(product.id), 0);
});
test("paying the same order twice marks the second payment for refund", async () => {
  const product = await makeProduct();
  const order = await makeOrder(product.id);
  const first = await payAtGateway(order.id, 100);
  const second = await payAtGateway(order.id, 100);
  await callback("success", { val_id: first });
  assert.match((await callback("success", { val_id: second })).location!, /payment=refund/);
  assert.equal(await getStock(product.id), 4);
});
test("when a farmer declines a paid order, stock returns and a refund is due", async () => {
  const product = await makeProduct();
  const order = await makeOrder(product.id, 2);
  await callback("success", { val_id: await payAtGateway(order.id, 200) });
  assert.equal((await call("farmer", "PATCH", `/api/orders/${order.id}/status`, { status: "CANCELLED" })).status, 200);
  assert.equal(await getStock(product.id), 5);
  assert.equal((await getOrder(order.id)).payments[0].status, "REFUND_DUE");
});

// ---------- Admin and stats ----------
test("admin can list users, change a role and block a user at once", async () => {
  const list = await call("admin", "GET", "/api/users?search=temp");
  assert.equal(list.data.total, 1);
  assert.equal(list.data.users[0].passwordHash, undefined);
  assert.equal((await call("admin", "PATCH", `/api/users/${ids.temp}`, { role: "FARMER" })).status, 200);
  assert.equal((await call("temp", "GET", "/api/stats/farmer")).status, 200, "new role works with the old token");
  assert.equal((await call("admin", "PATCH", `/api/users/${ids.temp}`, { isBlocked: true })).status, 200);
  assert.equal((await call("temp", "GET", "/api/auth/me")).status, 403, "old token stops working");
  assert.equal((await call("admin", "PATCH", `/api/users/${ids.admin}`, { role: "CUSTOMER" })).status, 400);
});
test("each role gets its own stats, and admin sees payments", async () => {
  assert.ok((await call("customer", "GET", "/api/stats/customer")).data.totalSpent > 0);
  assert.ok((await call("farmer", "GET", "/api/stats/farmer")).data.totalEarned > 0);
  const admin = (await call("admin", "GET", "/api/stats/admin")).data;
  assert.equal(admin.usersByRole.ADMIN, 1);
  assert.ok(admin.refundsDue >= 3);
  assert.ok((await call("admin", "GET", "/api/payments?status=REFUND_DUE")).data.total >= 3);
});
