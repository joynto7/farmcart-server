# FarmCart Server

REST API for FarmCart, an online store where customers buy farm produce directly from farmers.

## The problem

Farmers often sell through middlemen, so they earn less and customers pay more.
FarmCart lets a farmer list fixed packs of produce, and lets a customer order and pay online.

## Live links

- Client: _add after deployment_
- Server: _add after deployment_
- Client repository: _add link_

## Roles

| Role | Can do |
| --- | --- |
| Customer | Browse, order, pay, edit or cancel unpaid orders, see order history |
| Farmer | Add, edit and delete own products; approve, decline and complete paid orders |
| Admin | See all users, change roles, block users, see all orders and payments |

Test logins: `admin@farmcart.test`, `farmer@farmcart.test`, `customer@farmcart.test`.
Password: _add the demo password_

## Features

- Email and password login, plus Google login
- JWT middleware and role middleware
- Products: full CRUD, with search, filter, sort and pagination in the database
- Orders: create, read, update and delete, with ownership checks
- SSLCommerz sandbox payment, verified on the server
- Statistics for each role
- Zod validation on every input

## Tech stack

Node.js, Express 5, TypeScript, PostgreSQL, Prisma 7, Zod, JWT, bcrypt, SSLCommerz

## Run it on your computer

You need Node.js 22.12 or newer and a PostgreSQL database.

```bash
npm install
cp .env.example .env   # then fill in the values
npm run db:push        # creates the tables
npm run seed           # adds test users and products
npm run dev            # http://localhost:4000
```

Tests need a second, empty database with "test" in its name:

```bash
DATABASE_URL=postgresql://.../farmcart_test npm run db:push
TEST_DATABASE_URL=postgresql://.../farmcart_test npm test
```

## Folder structure

```
prisma/          database schema and seed data
src/config/      environment variables and database client
src/middleware/  verifyToken, requireRole, error handler
src/routes/      one file for each part of the API
src/services/    order rules, payment rules, SSLCommerz calls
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
| POST `/api/auth/login` | Everyone | `email, password` | `{ user }` |
| POST `/api/auth/google` | Everyone | `credential` | `{ user }` |
| POST `/api/auth/logout` | Everyone | | `{ message }` |
| GET `/api/auth/me` | Logged in | | `{ user }` |
| GET `/api/products` | Everyone | `search, category, minPrice, maxPrice, sort` | `{ products }` |
| GET `/api/products/:id` | Everyone | | `{ product }` |
| GET `/api/products/mine` | Farmer | | `{ products }` |
| POST `/api/products` | Farmer | `name, description, category, packSize, price, stock, imageUrl` | `{ product }` |
| PATCH `/api/products/:id` | Owner | Any of the fields above | `{ product }` |
| DELETE `/api/products/:id` | Owner | | `{ message }` |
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
| GET `/api/stats/farmer` | Farmer | | `{ ordersByStatus, totalEarned, products, lowStock }` |
| GET `/api/stats/admin` | Admin | | `{ ordersByStatus, totalSales, usersByRole, products, refundsDue }` |

- `GET /api/orders` returns your own orders, a farmer's paid orders, or all orders for an admin.
- `category`: `FRUITS`, `VEGETABLES`, `GRAINS`, `DAIRY_EGGS`, `HONEY_SPICES`
- `sort`: `newest`, `price_asc`, `price_desc`, `name`
- Payment status: `PENDING`, `PAID`, `FAILED`, `CANCELLED`, `REFUND_DUE`
- `price`, `stock` and `quantity` must be numbers, not text. Prices are whole taka.

### Connecting the Next.js client

```ts
// next.config.ts
async rewrites() {
  return [{ source: "/api/:path*", destination: `${process.env.SERVER_URL}/api/:path*` }];
}
```

Then call `fetch("/api/products")`. Never call the server's address from the browser, or the cookie will not work.

To pay, call `POST /api/payments/orders/:id` and then set `window.location.href = url`.
Afterwards the customer returns to one of these pages:

- `/dashboard/customer/orders/:id?payment=success`, `refund`, `failed` or `cancelled`
- `/dashboard/customer/orders?payment=error`, when the payment could not be checked

Use the query value only to show a message. Read the real status from `GET /api/orders/:id`.
