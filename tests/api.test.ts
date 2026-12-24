// Runs the real API against a test database, with a fake payment gateway.
// Usage: TEST_DATABASE_URL=postgresql://... npm test
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, mock, test } from "node:test";
import bcrypt from "bcrypt";

const testDatabase = process.env.TEST_DATABASE_URL;
if (!testDatabase) throw new Error("Set TEST_DATABASE_URL to an empty test database");

const GATEWAY_PORT = 4999;
process.env.DATABASE_URL = testDatabase;
process.env.GEMINI_API_KEY = "";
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
    name: who, email: `${who}@example.com`, password: "mango-tree-7", role,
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
    name: "Bad", email: "bad@example.com", password: "mango-tree-7", role: "ADMIN",
  });
  assert.equal(reply.status, 400);
});
test("the same email cannot register twice", async () => {
  const reply = await call("", "POST", "/api/auth/register", {
    name: "Again", email: "CUSTOMER@example.com", password: "mango-tree-7",
  });
  assert.equal(reply.status, 409);
});
test("a password that is easy to guess is refused", async () => {
  const signUp = (password: string) =>
    call("", "POST", "/api/auth/register", { name: "Easy", email: "easy@example.com", password });
  for (const easy of ["12345678", "password", "Password123", "qwerty123", "iloveyou!", "farmcart2026", "aaaaaaaa", "01712345678"]) {
    const reply = await signUp(easy);
    assert.equal(reply.status, 400, `${easy} was accepted`);
    assert.match(reply.data.message, /easy to guess/);
  }
  // A common word is fine when it is only a part of the password.
  assert.equal((await signUp("my password is long")).status, 201);

  const change = await call("customer", "PATCH", "/api/auth/password", { currentPassword: "mango-tree-7", newPassword: "password123" });
  assert.equal(change.status, 400);
  assert.match(change.data.message, /easy to guess/);
});
test("people who already have an easy password can still log in", async () => {
  const passwordHash = await bcrypt.hash("password123", 4);
  await prisma.user.create({ data: { name: "Old", email: "old@example.com", passwordHash } });
  assert.equal((await call("", "POST", "/api/auth/login", { email: "old@example.com", password: "password123" })).status, 200);
});
test("every reply has the security headers and does not name Express", async () => {
  for (const path of ["/", "/api/products", "/api/unknown", "/api/uploads/unknown.jpg"]) {
    const { headers } = await fetch(baseUrl + path);
    assert.equal(headers.get("x-powered-by"), null, path);
    assert.equal(headers.get("x-content-type-options"), "nosniff", path);
    assert.equal(headers.get("x-frame-options"), "DENY", path);
    assert.equal(headers.get("referrer-policy"), "strict-origin-when-cross-origin", path);
    assert.match(headers.get("content-security-policy") ?? "", /default-src 'none'/, path);
  }
});
test("login works, and a wrong password does not", async () => {
  const body = { email: "customer@example.com", password: "mango-tree-7" };
  assert.equal((await call("", "POST", "/api/auth/login", body)).status, 200);
  assert.equal((await call("", "POST", "/api/auth/login", { ...body, password: "wrong" })).status, 401);
});
test("after 5 wrong passwords even the right one has to wait 15 minutes", async () => {
  await register("guessed", "CUSTOMER");
  const login = (password: string, email = "guessed@example.com") =>
    call("", "POST", "/api/auth/login", { email, password });

  for (let n = 0; n < 5; n++) assert.equal((await login("wrong")).status, 401);
  const refused = await login("mango-tree-7");
  assert.equal(refused.status, 429);
  assert.match(refused.data.message, /Try again in 15 minutes/);
  // Capital letters are the same account, and other accounts are not affected.
  assert.equal((await login("mango-tree-7", "GUESSED@example.com")).status, 429);
  assert.equal((await login("mango-tree-7", "customer@example.com")).status, 200);

  mock.timers.enable({ apis: ["Date"], now: Date.now() + 15 * 60 * 1000 });
  try {
    assert.equal((await login("mango-tree-7")).status, 200);
  } finally {
    mock.timers.reset();
  }
});
test("many wrong passwords at the same moment do not get past the limit", async () => {
  await register("rushed", "CUSTOMER");
  const replies = await Promise.all(Array.from({ length: 12 }, () =>
    call("", "POST", "/api/auth/login", { email: "rushed@example.com", password: "wrong" })));
  assert.equal(replies.filter((reply) => reply.status === 401).length, 5);
  assert.equal(replies.filter((reply) => reply.status === 429).length, 7);
});
test("the limit does not tell which emails have an account", async () => {
  const login = () => call("", "POST", "/api/auth/login", { email: "nobody@example.com", password: "wrong" });
  for (let n = 0; n < 5; n++) assert.equal((await login()).status, 401);
  assert.equal((await login()).status, 429);
});
test("a right password starts the count again", async () => {
  await register("forgetful", "CUSTOMER");
  const login = (password: string) => call("", "POST", "/api/auth/login", { email: "forgetful@example.com", password });
  for (let round = 0; round < 2; round++) {
    for (let n = 0; n < 4; n++) assert.equal((await login("wrong")).status, 401);
    assert.equal((await login("mango-tree-7")).status, 200);
  }
});
test("an email that is too long is refused", async () => {
  const email = `${"a".repeat(260)}@example.com`;
  assert.equal((await call("", "POST", "/api/auth/login", { email, password: "wrong" })).status, 400);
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
  // Several categories, one farmer, and the stock filter.
  const count = async (query: string) =>
    (await call("", "GET", `/api/products?search=zebra&${query}`)).data.total;
  assert.equal(await count("category=GRAINS,FRUITS"), 4);
  const farmerId = (await call("", "GET", path)).data.products[0].farmerId;
  assert.equal(await count(`farmerId=${farmerId}`), 4);
  assert.equal(await count("farmerId=00000000-0000-4000-8000-000000000000"), 0);
  await prisma.product.updateMany({ where: { name: "Zebra Fruit" }, data: { stock: 0 } });
  assert.equal(await count("stock=in"), 3);
  assert.equal(await count("stock=out"), 1);
  assert.equal((await call("", "GET", "/api/products?category=GRAINS,CARS")).status, 400);
  assert.equal((await call("", "GET", "/api/products?farmerId=abc")).status, 400);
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

test("a save made from an old number is refused", async () => {
  const { id } = await makeProduct("farmer", { price: 100, stock: 4 });
  await prisma.product.update({ where: { id }, data: { stock: 3 } });
  const old = await call("farmer", "PATCH", `/api/products/${id}`, { stock: 14, expected: { stock: 4 } });
  assert.equal(old.status, 409);
  assert.equal((await prisma.product.findUniqueOrThrow({ where: { id } })).stock, 3);
  const fresh = await call("farmer", "PATCH", `/api/products/${id}`, { stock: 14, expected: { stock: 3 } });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.data.product.stock, 14);
});

test("farmer stats count the last 7 days", async () => {
  await register("seller", "FARMER");
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
  const paid = [
    [100, "PAID", 0],
    [200, "PAID", 10],
    [50, "PAID", 400],
    [400, "REFUND_DUE", 0],
  ] as const;
  for (const [amount, status, age] of paid) {
    await prisma.order.create({
      data: {
        customerId: ids.customer!, farmerId: ids.seller!, totalAmount: amount, ...delivery,
        payments: { create: { transactionId: `sale-${amount}`, amount, status, createdAt: daysAgo(age) } },
      },
    });
  }
  assert.equal((await call("seller", "GET", "/api/stats/farmer")).data.soldThisWeek, 100);
  const { salesSummary } = await import("../src/services/farmerData.js");
  assert.deepEqual(await salesSummary(ids.seller!), { week: 100, month: 300, total: 350 });
});

test("a user can edit only their own profile and password", async () => {
  await register("editor", "CUSTOMER");
  await register("neighbour", "CUSTOMER");
  const save = (body: object) => call("editor", "PATCH", "/api/auth/profile", body);

  assert.equal((await call("", "GET", "/api/auth/profile")).status, 401);
  assert.equal((await call("editor", "GET", "/api/auth/profile")).data.profile.hasPassword, true);

  const renamed = await save({ name: "New Name", email: "editor@example.com", role: "ADMIN" });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.profile.name, "New Name");
  assert.equal(renamed.data.profile.role, "CUSTOMER"); // extra fields are ignored

  assert.equal((await save({ name: "New Name", email: "other@example.com" })).status, 400);
  assert.equal(
    (await save({ name: "New Name", email: "neighbour@example.com", currentPassword: "mango-tree-7" })).status,
    409,
  );
  assert.equal(
    (await save({ name: "New Name", email: "other@example.com", currentPassword: "mango-tree-7" })).status,
    200,
  );

  const change = (currentPassword: string, newPassword: string) =>
    call("editor", "PATCH", "/api/auth/password", { currentPassword, newPassword });
  assert.equal((await change("wrong-password", "river-boat-9")).status, 400);
  assert.equal((await change("mango-tree-7", "short")).status, 400);
  assert.equal((await change("mango-tree-7", "river-boat-9")).status, 200);

  const login = (password: string) =>
    call("", "POST", "/api/auth/login", { email: "other@example.com", password });
  assert.equal((await login("mango-tree-7")).status, 401);
  assert.equal((await login("river-boat-9")).status, 200);
});

test("farm pages hide the exact place and contact details from strangers", async () => {
  await register("grower", "FARMER");
  await register("buyer", "CUSTOMER");
  const farm = () => call("buyer", "GET", `/api/farmers/${ids.grower}`);
  const place = { latitude: 23.85831, longitude: 90.26672, area: "Savar, Dhaka", address: "Plot 4" };

  assert.equal((await call("buyer", "PUT", "/api/auth/location", place)).status, 403);
  assert.equal((await call("grower", "PUT", "/api/auth/location", place)).status, 200);
  const saved = await call("grower", "PATCH", "/api/auth/profile", {
    name: "grower", email: "grower@example.com", phone: "01712345678", about: "Mangoes",
  });
  assert.equal(saved.data.profile.address, "Plot 4"); // a field that was not sent stays
  assert.equal((await call("grower", "PATCH", "/api/auth/profile", {
    name: "grower", email: "grower@example.com", photoUrl: "javascript:alert(1)",
  })).status, 400);

  const listed = (await call("", "GET", "/api/farmers")).data.farmers.find((f: { id: string }) => f.id === ids.grower);
  assert.deepEqual(listed.location, { latitude: 23.86, longitude: 90.27, exact: false });
  assert.equal(listed.phone, undefined);
  assert.equal(listed.address, undefined);

  assert.equal((await farm()).data.farmer.contact, null);
  const product = await makeProduct("grower");
  const order = await makeOrder(product.id, 1, "buyer");
  assert.equal((await farm()).data.farmer.contact, null); // not paid yet
  await prisma.order.update({ where: { id: order.id }, data: { status: "PAID" } });
  assert.deepEqual((await farm()).data.farmer.contact, { phone: "01712345678", address: "Plot 4" });

  assert.equal((await call("grower", "DELETE", "/api/auth/location")).status, 200);
  assert.equal((await farm()).data.farmer.location, null);
});
