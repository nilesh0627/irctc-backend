# IRCTC Backend — `user-service` Handbook

> Single-source reference for **architecture, IRCTC design decisions, progress, and FAANG-level backend concepts** learned while building this project.

## Table of Contents

1. [Progress & Project Structure](#1-progress--project-structure)
2. [Microservices & Database Architecture](#2-microservices--database-architecture)
3. [Request Flow & Folder Responsibilities](#3-request-flow--folder-responsibilities)
4. [PostgreSQL & Raw `pg` Guide](#4-postgresql--raw-pg-guide)
5. [Migrations (`node-pg-migrate`) & CI/CD](#5-migrations-node-pg-migrate--cicd)
6. [Docker & Local vs. Cloud Infra](#6-docker--local-vs-cloud-infra)
7. [Auth & 2-Step OTP Signup Design](#7-auth--2-step-otp-signup-design)
8. [REST API, Validation (Zod) & Security](#8-rest-api-validation-zod--security)
9. [Gotchas & Quick Commands](#9-gotchas--quick-commands)

---

## 1. Progress & Project Structure

### Current Status

| Stage | Scope | Status |
| :--- | :--- | :--- |
| **Stage 0 — Foundation** | Express 5, TS, Winston logger, `AppError` + error middleware, Docker (`postgres` + `redis`), `pg` pool + startup check, `node-pg-migrate`, `users` table | ✅ Done |
| **Stage 1 — Identity Core** | `signup/request-otp`, `signup/verify-otp` (JWT + cookie), `login`, `authMiddleware`, `GET /me` | 🚧 In Progress |
| **Stage 2 — User Features** | `GET/PATCH /users/me`, `saved_passengers` CRUD | ⏳ Planned |
| **Stage 3 — Auth Hardening** | Refresh token rotation, logout/revocation, Redis rate limiting, password reset | ⏳ Planned |
| **Stage 4 — Integration** | Kafka events (`user.registered`, `auth.otp_requested`), containerize `user-service`, `api-gateway` | ⏳ Planned |

### Repository Layout

```text
irctc-backend/              ← Monorepo root
├── docker/
│   └── init_dbs.sql        ← Creates per-service logical DBs on Postgres first boot
├── docker-compose.yml      ← Shared local infra (Postgres + Redis; Kafka later)
└── user-service/
    ├── migrations/         ← Timestamped pure SQL migrations (node-pg-migrate)
    ├── src/
    │   ├── index.ts        ← Entry point (DB startup ping + app.listen)
    │   ├── app.ts          ← Express app, middlewares, route mounting
    │   ├── configs/        ← env, logger, db (pg Pool), redis
    │   ├── routes/         ← URL + HTTP method wiring
    │   ├── schemas/        ← Zod request validation + z.infer TS types
    │   ├── controllers/    ← HTTP layer (req/res only)
    │   ├── services/       ← Business logic (OTP, bcrypt, Redis, Kafka)
    │   ├── repositories/   ← SQL queries only (pg Pool)
    │   ├── middlewares/    ← reqLogger, errorMiddleware, (future: auth, validate)
    │   ├── kafka/          ← Event producer/consumer
    │   └── utils/          ← AppError classes & helpers
    ├── .env                ← Local secrets (untracked)
    ├── tsconfig.json       ← ESM (nodenext) + verbatimModuleSyntax
    └── package.json        ← Scripts & dependencies
```

---

## 2. Microservices & Database Architecture

### Database-per-Service Pattern

```mermaid
flowchart TB
  Client["Client (Web / Mobile)"] --> GW["API Gateway"]
  GW --> US["user-service"]
  GW --> BS["booking-service"]
  GW --> IS["inventory-service"]
  GW --> PS["payment-service"]
  US -. "Kafka events" .-> NS["notification-service"]
  IS -. "Kafka events" .-> SS["search-service"]

  subgraph PG["Single Postgres Instance (Local Docker / Starter RDS)"]
    DB1[("user_service DB")]
    DB2[("booking_service DB")]
    DB3[("inventory_service DB")]
    DB4[("payment_service DB")]
  end

  US --> DB1
  BS --> DB2
  IS --> DB3
  PS --> DB4

  subgraph RD["Redis (Namespaced Keys)"]
    RK["user:* | inventory:*"]
  end

  US --> RD
  IS --> RD
```

> **Golden Rule:** One microservice **never** queries or `JOIN`s another microservice's database directly. Normal SQL `JOIN`s *inside* a service's own DB are fast and encouraged.

### DB Isolation Options

| Option | Isolation | Best Use Case | Verdict |
| :--- | :--- | :--- | :--- |
| **1 DB, 1 shared schema** | None | Modular monoliths | Bad with microservices (creates distributed monolith) |
| **1 DB, schema-per-service** | Logical only (cross-schema `JOIN` works unless `REVOKE`d) | Small teams with strict DB roles | Easy to accidentally leak coupling |
| **1 Instance, DB-per-service** | Physical (connection locked to 1 DB; no cross-DB `JOIN`) | Microservices & IRCTC learning | **Our pick** (easy to split hot DBs to dedicated RDS later) |

*(Caveat: Postgres technically has `postgres_fdw`/`dblink` to bridge DBs, but it is off by default and never used to bypass microservice boundaries. In prod, also give each service its own least-privilege DB user.)*

### How Services Share Data Across Boundaries

| Pattern | When to Use | IRCTC Example |
| :--- | :--- | :--- |
| **ID + JWT Claims** | Just need *who* made the request | `bookings.user_id` is a plain UUID (no cross-DB FK); gateway verifies JWT |
| **Sync API (REST / gRPC)** | Need live, authoritative truth *right now* | `booking-service` calls `inventory-service` to hold a seat |
| **Snapshot at Write Time** | Historical records that must never drift | Copy passenger `name`, `age`, `fare` into `booking_passengers` |
| **Kafka Event + Local Copy** | Async / read-heavy; slight delay is fine | `user.updated` → `notification-service` stores `{ user_id, email }` |
| **API Composition (Gateway/BFF)** | UI page combining multiple services | Gateway calls `booking` + `inventory` in parallel |

### Build Order (Vertical Slices)

> **Working → Secure → Connected → Scalable** — always build in dependency order instead of building all infra upfront.

```mermaid
flowchart LR
  S0["Stage 0: Foundation (Express, DB, Errors)"] --> S1["Stage 1: Identity Core (OTP Signup, Login, /me)"]
  S1 --> S2["Stage 2: User Features (Profile, Passengers)"]
  S2 --> S3["Stage 3: Hardening (Refresh, Rate Limit, Reset)"]
  S3 --> S4["Stage 4: Integration (Kafka, Gateway, Docker)"]
```

---

## 3. Request Flow & Folder Responsibilities

```mermaid
flowchart LR
  Req["HTTP Request"] --> Route["routes/"]
  Route --> MW["middlewares/"]
  MW --> Schema["schemas/ (Zod)"]
  Schema --> Ctrl["controllers/"]
  Ctrl --> Svc["services/"]
  Svc --> Repo["repositories/"]
  Repo --> DB[("PostgreSQL")]
  Svc --> Redis[("Redis")]
  Svc -. "Stage 4" .-> Kafka["kafka/"]
```

| Folder | Responsibility | Must NOT Contain |
| :--- | :--- | :--- |
| **`configs/`** | Env config, Winston logger, `pg` Pool, Redis client | Business logic, route handlers |
| **`routes/`** | Maps relative path + HTTP method → middleware → controller *(mount `/api/v1/...` once in `app.ts`)* | SQL, validation rules, business logic |
| **`middlewares/`** | Cross-cutting Express hooks (`reqLogger`, `errorMiddleware`, `authMiddleware`) | Feature SQL or business rules |
| **`schemas/`** | Zod API input schemas (`req.body`/`params`/`query`) + `z.infer` TS types | DB queries, `req`/`res`, business rules |
| **`controllers/`** | HTTP layer: read validated input, call service, set status/cookies, return JSON *(Express 5 auto-catches rejected `async` errors)* | SQL, `bcrypt`, OTP/JWT logic |
| **`services/`** | Business logic: rules, OTP, `bcrypt`, Redis, Kafka, calls repos, throws `AppError` | Express `req`/`res`, raw SQL |
| **`repositories/`** | Pure SQL via `pg` `pool.query`; returns typed rows or `null`; maps DB errors (`23505` → `ConflictError`) | HTTP `req`/`res`, `bcrypt`, JWT, OTP |
| **`kafka/`** | Event producer/consumer handlers | Express `req`/`res` |
| **`utils/`** | Shared helpers & `AppError` subclasses | Feature business logic |
| **`migrations/`** | Timestamped pure SQL schema changes (`node-pg-migrate`) | App runtime code |

> **ORM vs. Raw `pg` Decision:** `user-service` uses **raw `pg`** to master pools, SQL DDL, constraints, error codes, and transactions first (~2–4 tables). Larger services later (`booking`, `inventory`) can layer **Drizzle** on top of `pg` while keeping raw SQL for `FOR UPDATE` locking and `EXPLAIN ANALYZE`.

---

## 4. PostgreSQL & Raw `pg` Guide

### `Client` vs. `Pool` & Connection Lifecycle

```mermaid
flowchart TD
  Start["new Pool({ max: 10 }) — 0 open connections (lazy)"] --> Ping["Startup: connectToDB() runs SELECT NOW()"]
  Ping --> Check{"DB reachable?"}
  Check -- No --> Exit["Log error + process.exit(1)"]
  Check -- Yes --> Listen["app.listen(PORT)"]
  Listen --> Req{"Request type?"}
  Req -- "Single query" --> PQ["pool.query() — borrow, run 1 query, auto-release"]
  Req -- "Multi-query transaction" --> PC["pool.connect() — pin 1 client"]
  PC --> Txn["BEGIN -> client.query(...) -> COMMIT / ROLLBACK"]
  Txn --> Rel["finally: client.release() back to pool"]
```

| Concept | Key Detail |
| :--- | :--- |
| **Why `Pool`?** | Each Postgres connection runs a TCP/TLS + auth handshake and **forks a dedicated OS process** with RAM overhead. `Pool` reuses connections and caps concurrency with `max`. |
| **Why `connectToDB()`?** | `new Pool(...)` is lazy (0 connections at init). Running `SELECT NOW()` before `app.listen()` catches bad creds/dead DB immediately at boot. |
| **Why `process.exit(1)`?** | Tells Docker/K8s/PM2 the app crashed (`0` = clean exit). |
| **`idleTimeoutMillis`** | Closes unused *idle* connections after N ms to free Postgres RAM/slots. |
| **`connectionTimeoutMillis`** | Fails if `pg` cannot *acquire* a connection within N ms (DB down or pool full). Does **not** stop an already-running slow SQL query (use Postgres `statement_timeout`). |
| **`pool.on("error")`** | Handles errors on *idle* pooled connections so Node doesn't crash on an unhandled event. |
| **Always `client.release()`** | Only for `pool.connect()`; put it in `finally` or your pool leaks and hangs all future requests. |
| **What ORMs still leave to you** | Pool sizing (`max`), `pool.on("error")`, using `tx` (not global `db`) inside txns, graceful `pool.end()`, keeping txns short, and locking strategy. |

### Transaction Scenarios

| Scenario | How to Handle |
| :--- | :--- |
| **Mid-way query/JS failure** | `ROLLBACK` in `catch`, rethrow to `errorMiddleware`, `client.release()` in `finally` |
| **Single conditional write** | Skip `BEGIN`/`COMMIT` — use atomic `UPDATE seats SET status='BOOKED' WHERE id=$1 AND status='AVAILABLE' RETURNING *` |
| **Race condition (double-booking)** | `SELECT ... FROM seats WHERE id=$1 FOR UPDATE` inside a transaction |
| **Optional step fails** | `SAVEPOINT sp1` → `ROLLBACK TO SAVEPOINT sp1` → keep going and `COMMIT` |
| **Deadlock (`40P01`) / Serialization (`40001`)** | Retry whole transaction 2–3× with short backoff; lock rows in consistent order (`ORDER BY id`) |
| **External API / email / Kafka** | **Never** call inside a DB transaction (holds locks while waiting) |
| **Consistent multi-`SELECT` read** | `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY` |

### Query Safety & `users` Table Design

- Always use parameterized queries (`$1, $2, ...`) — **never** string interpolation (prevents SQL injection).
- Use `RETURNING` on writes and explicitly list safe columns (never return `password_hash`).
- TS generics on `pool.query<Row>(...)` are **compile-time only** (no runtime check).

#### `pg` `QueryResult` Shape (`const res = await pool.query(...)`)

| Field | Type | What It Contains |
| :--- | :--- | :--- |
| **`res.command`** | `string` | `"SELECT"` \| `"INSERT"` \| `"UPDATE"` \| `"DELETE"` |
| **`res.rowCount`** | `number \| null` | Number of rows returned or affected |
| **`res.rows`** | `T[]` | **Always an array** (even for 0 or 1 row) — use `res.rows[0] ?? null` for single-row lookups |
| **`res.fields`** | `FieldDef[]` | Column metadata (`name`, `dataTypeID`, etc.) |

| Code | Meaning | Typical HTTP Error |
| :--- | :--- | :--- |
| `23505` | Unique violation (e.g. duplicate email) | `409 ConflictError` |
| `23503` | Foreign key violation | `400 BadRequestError` |
| `23502` | `NOT NULL` violation | `400 BadRequestError` |
| `22P02` | Invalid syntax (e.g. bad UUID) | `400 BadRequestError` |

| `users` Column Choice | Why |
| :--- | :--- |
| `UUID DEFAULT gen_random_uuid()` | Safe to expose in JWTs/URLs (no ID enumeration); unique across microservices |
| `first_name TEXT NOT NULL`, `last_name TEXT` | Lossless to combine; nullable `last_name` supports single-word Indian names |
| `TEXT` over `VARCHAR(255)` | Identical perf in Postgres; enforce business length limits in Zod |
| `email TEXT NOT NULL UNIQUE` | Atomic DB-level uniqueness under concurrent signups (`23505`) |
| `CHECK (role IN ('USER','ADMIN'))` | Simpler to alter later than Postgres `ENUM` |
| `TIMESTAMPTZ` | Always store timezone-aware UTC timestamps |

---

## 5. Migrations (`node-pg-migrate`) & CI/CD

### Why `node-pg-migrate`?

| Option | Tracking | Rollback | Concurrency Lock | Verdict |
| :--- | :--- | :--- | :--- | :--- |
| Manual `psql` / `docker exec` | None | None | None | Only for 1-off experiments |
| Custom `migrate.ts` script | Manual table | Hand-rolled | Hand-rolled | Good to learn internals, fragile in prod |
| **`node-pg-migrate`** | `pgmigrations` | `-- Down Migration` | Advisory lock | **Our pick** (pure SQL, team-safe) |
| ORM (`drizzle-kit` / Prisma) | Built-in | Varies | Built-in | Good for future ORM-based services |

- **Why `-D` (`devDependencies`):** Migrations are a CLI deploy step, not imported by the running Express server.
- **Why `CREATE DATABASE` does NOT belong in migrations:** (1) `node-pg-migrate` connects *to* `user_service` first, (2) Postgres forbids `CREATE DATABASE` inside a transaction block, (3) least privilege — infra creates DB/user, migrations only touch tables/indexes.
- **`--database-url-var=DB_CONNECTION_STR`:** Passes the env var *name* (not value); `node-pg-migrate` auto-loads `.env` via `dotenv`. *(No comments allowed inside `package.json`.)*
- **Schema folder:** Use the default **`public`** schema inside each service's own DB.

### CI/CD Order & Zero-Downtime Expand-and-Contract

```mermaid
flowchart LR
  T["1. Lint & Test (no prod DB)"] --> B["2. Build Docker Image ONCE (no prod secrets)"]
  B --> DS["3. Deploy Staging: migrate:up -> rollout"]
  DS --> DP["4. Deploy Prod: migrate:up -> rollout"]
```

Never edit an already-shared/applied migration. When renaming/splitting a column (e.g. `full_name` → `first_name`, `last_name`) on live RDS data:

```mermaid
flowchart LR
  E["1. Expand: ADD nullable cols"] --> DW["2. Deploy v1: dual-write old + new"]
  DW --> BF["3. Backfill in small batches"]
  BF --> SR["4. Deploy v2: read new cols only"]
  SR --> C["5. Contract: NOT NULL (NOT VALID + VALIDATE) + DROP old col"]
```

*(Local-only shortcut before any shared release: `npm run migrate:down` → edit SQL → `npm run migrate:up`.)*

---

## 6. Docker & Local vs. Cloud Infra

### Compose Mapping Reference

| Layer | Local (Docker Compose) | AWS | GCP | Azure | Free Side-Project |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **PostgreSQL** | `postgres:17-alpine` | RDS / Aurora | Cloud SQL | Azure DB for PostgreSQL | Neon / Supabase |
| **Redis** | `redis:7-alpine` | ElastiCache (Redis/Valkey) | Memorystore | Azure Managed Redis | Upstash / Redis Cloud |

### Key Docker Rules

| Rule | Detail |
| :--- | :--- |
| **`volumes:` (`source:dest`, no space after `:`)** | `postgres_data:/var/lib/postgresql/data` = **named volume** (persists; `down` keeps, `down -v` wipes). `./docker/init_dbs.sql:/docker-entrypoint-initdb.d/init_dbs.sql:ro` = **bind mount** (runs **once** on empty volume; folder path is hardcoded in Postgres image). |
| **`healthcheck`** | `["CMD-SHELL", "pg_isready -U nilesh0627 -d postgres"]` ensures Postgres accepts queries before dependent services boot (`depends_on: condition: service_healthy`). |
| **Hostname** | On Mac (`npm run dev`, DB GUI, `psql`) → **`localhost:5432`**. Inside Compose → **`postgres:5432`** (service name). |
| **Prod URLs** | Swap `DB_CONNECTION_STR` / `REDIS_URL` (`rediss://` TLS + auth in private VPC). Prefix Redis keys by service (`user:*`). |
| **Dev loop** | Infra in Docker Compose + active service via `npm run dev` (zero rebuilds when installing packages). Containerize a service once its core slice works. |
| **macOS Docker** | Containers need a Linux kernel → **OrbStack** or Docker Desktop runs a lightweight Linux VM behind the scenes (identical CLI). |
| **Onboarding data** | Never copy raw prod PII to laptops. Use **migrations + idempotent `seed.ts`** (`ON CONFLICT DO NOTHING`) or **anonymized/filtered `pg_dump -Fc` + `pg_restore`**. Redis always starts empty locally. |

---

## 7. Auth & 2-Step OTP Signup Design

```mermaid
sequenceDiagram
  participant C as Client (UI / Mobile)
  participant A as user-service API
  participant R as Redis (TTL)
  participant DB as PostgreSQL
  participant N as Logger (Stage 4: Kafka)

  C->>A: POST /api/v1/auth/signup/request-otp (first_name, last_name?, email, password)
  A->>A: Zod validate + normalize email
  A->>R: Check cooldown (user:signup:cooldown:email)
  A->>DB: SELECT id FROM users WHERE email = $1
  DB-->>A: Not found (409 if exists)
  A->>A: crypto.randomInt OTP + bcrypt(password) + sha256(otp)
  A->>R: Store pending signup (EX 300) + attempts=0 + cooldown (EX 60)
  A->>N: Send/log OTP (never return in HTTP response)
  A-->>C: 200 OK ("OTP sent")

  C->>A: POST /api/v1/auth/signup/verify-otp (email, otp)
  A->>A: Zod validate + normalize email
  A->>R: Fetch pending record + atomic INCR attempts (max 5)
  A->>A: crypto.timingSafeEqual(sha256(otp), storedOtpHash)
  A->>DB: INSERT INTO users ... RETURNING safe fields (catch 23505 -> 409)
  A->>R: DELETE OTP & attempts keys (single-use)
  A-->>C: 201 Created + JWT (httpOnly cookie for web)
```

### Security & Production Decisions

| Topic | Decision / Rule |
| :--- | :--- |
| **Pending signup in Redis** | Keeps `users` 100% verified; auto-expires abandoned signups via TTL. *(Alternative for low-friction SaaS: insert user with `email_verified = false`.)* |
| **`confirm_password`** | UI-only typo check — never in API payload or DB. |
| **Client-side hashing** | **Never hash passwords in the browser** (**pass-the-hash** vulnerability + blocks algorithm upgrades). Send raw password in `POST` JSON over HTTPS; hash only on backend. Never log `req.body`. |
| **Password hashing** | **`bcrypt`** (cost `10–12`, **max 72 bytes** → enforce `.max(72)` in Zod; native C++ addon). *Interview note: OWASP ranks `argon2id` #1.* |
| **OTP generation & storage** | `crypto.randomInt(100000, 1000000)` (never `Math.random()`). Store **SHA-256 hash**, compare with `crypto.timingSafeEqual`. |
| **Brute-force & spam** | Separate Redis counter with atomic **`INCR`** (max 5 tries → delete OTP key; production adds Lua script for atomic check+delete) + 60s resend cooldown + hourly/IP limits + CAPTCHA in prod. |
| **User enumeration** | `409` on Step 1 leaks registered emails (fine for v1 UX); high-security apps return generic `200` and privately email *"account exists"*. |
| **JWT delivery** | Web: `httpOnly; Secure; SameSite=Lax` cookie (XSS-safe). Mobile: JSON body → OS keychain. |

---

## 8. REST API, Validation (Zod) & Security

### API Path & Versioning

| Prefix | Purpose |
| :--- | :--- |
| `/api/v1/auth/*` | Signup, login, logout, refresh, password reset |
| `/api/v1/users/*` | Profile (`/me`), saved passengers |
| `/internal/*` | Private service-to-service routes (blocked at `api-gateway`) |
| `/health` | Unversioned infra probe at root |

- Bump to `/api/v2/...` **only** for breaking changes (field renames/removals/type changes); additive optional fields stay in `v1`.
- Interview alternatives to URL versioning: Header versioning (Stripe/GitHub) and Query param (`?v=2`).

### Validation Layers (Where Does Each Check Go?)

| Check Type | Zod (API layer) | Service (DB pre-check) | Postgres (DB layer) |
| :--- | :--- | :--- | :--- |
| **Shape / format** (`min`/`max`, email, `role`, `NOT NULL`) | ✅ Always | ❌ No | ✅ Always (free safety net) |
| **`UNIQUE` / `FK` on direct write** (`INSERT`/`UPDATE`) | ❌ No | ❌ Skip `SELECT` | ✅ Catch `23505` / `23503` |
| **`UNIQUE` before side effect** (OTP, SMS, payment) | ❌ No | ✅ Pre-check `SELECT` | ✅ Still catch `23505` on final write |

### Zod v4 & TypeScript Notes

- **3 meanings of "schema":** (1) Zod request schema (`src/schemas/`), (2) DB table schema (`migrations/*.sql`), (3) Postgres namespace (`public`).
- Always chain **`.trim()` before `.min()`** so `"   "` fails `.min(1)`.
- Use top-level **`z.email("msg")`** (`z.string().email()` is deprecated in Zod v4).
- Pass custom messages as 1st arg on no-value validators (`z.email("msg")`), 2nd arg on value validators (`.min(8, "msg")`).
- **`z.infer<typeof schema>`** derives a compile-time TS type from the runtime schema (single source of truth).
- `tsconfig.json`: `"module": "nodenext"` → `.js` local imports; `"verbatimModuleSyntax": true` → `import { Pool, type PoolClient }`.

---

## 9. Gotchas & Quick Commands

### Common Gotchas Hit in This Repo
- **`nodemon` doesn't watch `.ts` files by default** → use **`tsx watch src/index.ts`** in `"dev"`.
- **Passwords with `@` in `DB_CONNECTION_STR`** → URL-encode `@` as `%40` (or avoid `@` in local dev passwords).
- **`.gitignore` ignores only untracked files** → previously committed `node_modules/` or `.env` stay tracked until `git rm -r --cached ...`. (`node_modules/.package-lock.json` is normal locally, never commit it.)
- **SQL migration headers in `node-pg-migrate`** → must be singular **`-- Up Migration`** / **`-- Down Migration`** with `;` terminating every statement.
- **Database Client extension** hides/collapses the `public` schema label when only one schema exists; tables appear under `user_service → Tables` after running migrations and refreshing.

### Daily Commands Cheat Sheet

```bash
# From irctc-backend/
docker compose up -d          # start / add new infra services without wiping existing ones
docker compose ps             # check health status
docker compose down           # stop containers (keeps postgres_data volume)
docker volume ls              # inspect Docker volumes (irctc-backend_postgres_data)

# Inspect Postgres directly
docker exec -it irctc-postgres psql -U nilesh0627 -d user_service -c "\d users"

# From user-service/
npm run dev                   # starts server with tsx watch
npm run migrate:up            # apply pending SQL migrations
npm run migrate:down          # rollback latest SQL migration
```
