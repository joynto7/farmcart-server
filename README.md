# FarmCart Server

REST API for FarmCart, an online store where customers buy farm produce directly from farmers.

## The problem

Farmers often sell through middlemen, so they earn less and customers pay more.
FarmCart lets a farmer list fixed packs of produce, and lets a customer order and pay online.

## Live links

- Client: https://farmcart-client.vercel.app
- Server: https://farmcart-server.onrender.com (sleeps when idle, so the first answer can take up to a minute)
- Client repository: https://github.com/joynto7/farmcart-client

## Roles

| Role | Can do |
| --- | --- |
| Customer | Browse, order, pay, edit or cancel unpaid orders, see order history |
| Farmer | Add, edit and delete own products; approve, decline and complete paid orders |
| Admin | See all users, change roles, block users, see all orders and payments |

Test logins: `admin@farmcart.test`, `farmer@farmcart.test`, `farmer2@farmcart.test`, `customer@farmcart.test`.
On your own computer the password is the `SEED_PASSWORD` you choose in `.env`.
Password on the live site: sent with the submission.

## Features

- Email and password login, plus Google login
- A limit on wrong passwords, and easy passwords are refused
- JWT middleware and role middleware
- Products: full CRUD, with search, filter, sort and pagination in the database
- Orders: create, read, update and delete, with ownership checks
- SSLCommerz sandbox payment, verified on the server
- Farm profiles with a location, and photo upload for products
- Statistics for each role
- AI help (optional): a shopping chat, a farm chat and a product draft from a photo
- Zod validation on every input, and security headers on every reply

## Tech stack

Node.js, Express 5, TypeScript, PostgreSQL, Prisma 7, Zod, JWT, bcrypt, SSLCommerz, Claude or Gemini for the AI

## Run it on your computer

You need Node.js 22.12 or newer and a PostgreSQL database.

```bash
npm install
cp .env.example .env   # then fill in the values
npm run db:push        # creates the tables
npm run seed           # adds test users and products
npm run dev            # http://localhost:4000
```

What to fill in:

| Setting | Needed? |
| --- | --- |
| `DATABASE_URL` | Yes. An empty PostgreSQL database |
| `JWT_SECRET` | Yes, 32 letters or more. Make one with `openssl rand -hex 32` |
| `SEED_PASSWORD` | Yes, for `npm run seed`. All test users get this password |
| `SSLCOMMERZ_STORE_ID`, `SSLCOMMERZ_STORE_PASSWORD` | Yes. A sandbox store is free at developer.sslcommerz.com. To look around without paying, write any text |
| `CLIENT_URL`, `SERVER_URL` | The example values are right for your own computer |
| `GOOGLE_CLIENT_ID` | No. Empty: Google login is off |
| `ANTHROPIC_API_KEY` or `GEMINI_API_KEY` | No. Empty: the AI is off and the shop works as before |

Then start the website: see the README of `farmcart-client`.

Tests need a second, empty database with "test" in its name:

```bash
DATABASE_URL=postgresql://.../farmcart_test npm run db:push
TEST_DATABASE_URL=postgresql://.../farmcart_test npm test
```

## Folder structure

```
prisma/          database schema and seed data
src/config/      environment variables and database client
src/middleware/  verifyToken, requireRole, security headers, error handler
src/routes/      one file for each part of the API
src/services/    order rules, payment rules, SSLCommerz calls, login limit, AI
src/validation/  Zod schemas
tests/           API tests
```

A request goes: route -> `verifyToken` -> `requireRole` -> Zod check -> database -> JSON reply.
Any error goes to `errorHandler`.

## Where the token is stored, and why

The JWT is in an **httpOnly cookie**, not in localStorage. JavaScript cannot read this cookie,
so a script injected into the page cannot steal the token. The cookie is also `SameSite=Lax`,
so other websites cannot send it with their POST requests, and `Secure` on the live site.

The Next.js client forwards `/api/*` to this server. The browser sees one website,
so the cookie is first-party and is not blocked.

## Passwords and login

- Passwords are stored as a bcrypt hash, never as text.
- A new password needs 8 characters. Common words, also with numbers behind them, and numbers alone
  are refused (`src/validation/password.ts`). Old accounts can still log in.
- After 5 wrong passwords for one email, the next try has to wait up to 15 minutes
  (`src/services/loginLimit.ts`). It counts per email and not per visitor, because the website forwards
  every request, so all visitors seem to have the same address.

## Design decision: stock drops only after a verified payment

If stock dropped when an order was created, unpaid orders could block products for everyone.
So the server reduces stock only after SSLCommerz confirms the payment.

This creates a new problem: two customers can pay for the last pack at the same time.
The server solves it with one database transaction that reduces stock only
`where stock >= quantity`. The second customer's order is cancelled and
their payment is marked `REFUND_DUE`, so the admin can see it.

Refunds are only marked, not sent. The admin makes them in the SSLCommerz panel.

## Order status

| From | To | Who |
| --- | --- | --- |
| PENDING | PAID | Only a verified payment |
| PENDING | CANCELLED | Customer |
| PAID | APPROVED | Farmer |
| PAID | CANCELLED | Farmer (stock returns, payment becomes `REFUND_DUE`) |
| APPROVED | COMPLETED | Farmer |

## API

Every error looks like `{ "message": "..." }`.
Every list replies with `total`, `page` and `totalPages`, and accepts `page` and `limit`.

| Method and path | Who | Body or query | Reply |
| --- | --- | --- | --- |
| POST `/api/auth/register` | Everyone | `name, email, password, role` (`CUSTOMER` or `FARMER`) | `{ user }` |
| POST `/api/auth/login` | Everyone | `email, password` | `{ user }`. After 5 wrong passwords for one email: 429 for 15 minutes |
| POST `/api/auth/google` | Everyone | `credential` | `{ user }` |
| POST `/api/auth/logout` | Everyone | | `{ message }` |
| GET `/api/auth/me` | Logged in | | `{ user }` |
| GET `/api/auth/profile` | Logged in | | `{ profile }` |
| PATCH `/api/auth/profile` | Logged in | `name, email, phone, address, photoUrl, coverUrl, about`, and `currentPassword` for a new email | `{ profile }` |
| PATCH `/api/auth/password` | Logged in | `currentPassword, newPassword` | `{ message }` |
| PUT `/api/auth/location` | Farmer | `latitude, longitude, area, address, showExactLocation` | `{ profile }` |
| DELETE `/api/auth/location` | Farmer | | `{ profile }` |
| GET `/api/farmers` | Everyone | | `{ farmers }`, only farms with a location |
| GET `/api/farmers/:id` | Everyone | | `{ farmer }` with products. Phone and address only for customers who paid this farmer |
| GET `/api/products` | Everyone | `search, category, farmerId, stock, minPrice, maxPrice, sort` | `{ products }` |
| GET `/api/products/:id` | Everyone | | `{ product }` |
| GET `/api/products/mine` | Farmer | | `{ products }` |
| POST `/api/products` | Farmer | `name, description, category, packSize, price, stock, imageUrl` | `{ product }` |
| PATCH `/api/products/:id` | Owner | Any of the fields above. With `expected: { price, stock }`: 409 if the product changed meanwhile | `{ product }` |
| DELETE `/api/products/:id` | Owner | | `{ message }` |
| POST `/api/uploads` | Farmer | A JPEG photo, 2 MB at most | `{ imageUrl }` |
| POST `/api/orders` | Customer | `phone, address, items: [{ productId, quantity }]` | `{ order }` |
| GET `/api/orders` | Logged in | `status` | `{ orders }` |
| GET `/api/orders/:id` | Logged in | | `{ order }` |
| PATCH `/api/orders/:id` | Customer | `phone, address` | `{ message }` |
| PATCH `/api/orders/:id/status` | Customer, Farmer | `status` | `{ message }` |
| DELETE `/api/orders/:id` | Customer | Cancelled orders only | `{ message }` |
| POST `/api/payments/orders/:id` | Customer | | `{ url }` |
| GET `/api/payments` | Admin | `status` | `{ payments }` |
| GET `/api/users` | Admin | `search, role` | `{ users }` |
| PATCH `/api/users/:id` | Admin | `role` or `isBlocked` | `{ user }` |
| GET `/api/stats/customer` | Customer | | `{ ordersByStatus, totalSpent }` |
| GET `/api/stats/farmer` | Farmer | | `{ ordersByStatus, totalEarned, soldThisWeek, products, lowStock }` |
| GET `/api/stats/admin` | Admin | | `{ ordersByStatus, totalSales, usersByRole, products, refundsDue }` |
| GET `/api/ai/status` | Everyone | | `{ enabled, company }` |
| POST `/api/ai/chat` | Customer | `messages, location` | An answer, and baskets to choose from |
| POST `/api/ai/ask` | Customer | `text, location` | Up to 3 baskets for one sentence |
| POST `/api/ai/farmer-chat` | Farmer | `messages` | An answer, and changes to confirm |
| POST `/api/ai/listing` | Farmer | `imageUrl` of an uploaded photo | `{ draft }` with name, category and description |
| GET `/api/ai/price-hint` | Farmer | `name, category, packSize` | `{ hint }` from prices in the shop, without AI |

- `GET /api/orders` returns your own orders, a farmer's paid orders, or all orders for an admin.
- `category`: `FRUITS`, `VEGETABLES`, `GRAINS`, `DAIRY_EGGS`, `HONEY_SPICES` (several allowed, separated by commas; `farmerId` too)
- `stock`: `in` or `out`
- `sort`: `newest`, `price_asc`, `price_desc`, `name`
- Payment status: `PENDING`, `PAID`, `FAILED`, `CANCELLED`, `REFUND_DUE`
- `price`, `stock` and `quantity` must be numbers, not text. Prices are whole taka.
- The AI only suggests. It never writes to orders or products; the user confirms with a button.

### Connecting the Next.js client

```ts
// next.config.ts
async rewrites() {
  return [{ source: "/api/:path*", destination: `${process.env.API_URL}/api/:path*` }];
}
```

Then call `fetch("/api/products")`. Never call the server's address from the browser, or the cookie will not work.

To pay, call `POST /api/payments/orders/:id` and then set `window.location.href = url`.
Afterwards the customer returns to one of these pages:

- `/dashboard/customer/orders/:id?payment=success`, `refund`, `failed` or `cancelled`
- `/dashboard/customer/orders?payment=error`, when the payment could not be checked

Use the query value only to show a message. Read the real status from `GET /api/orders/:id`.

## Deploy on Render

`render.yaml` holds the settings, so Render only asks for the secret values.
Set `CLIENT_URL` to the website's address and `SERVER_URL` to this API's address,
because SSLCommerz sends its answer there. Then create the tables and the test users once from your
own computer, with the live `DATABASE_URL`: `npm run db:push` and `npm run seed`.
The AI keys are optional and not in `render.yaml`; add them in Render if you want the AI.

## Known limits

- The login limit is kept in memory: a restart clears it, and it works for one server only.
- Uploaded photos are saved in a folder of the server. Render's free plan empties it at every restart,
  so use photo links there, or a paid disk.
- Refunds are marked, not sent.
- There is no password reset yet, because the project sends no emails.
