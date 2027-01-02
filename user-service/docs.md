# IRCTC Backend — `user-service` Handbook

> Single-source reference for **architecture, IRCTC design decisions, progress, and FAANG-level backend concepts** learned while building this project.

## Table of Contents

1. [Progress & Project Structure](#1-progress--project-structure)
2. [Microservices & Database Architecture](#2-microservices--database-architecture)
3. [Request Flow & Folder Responsibilities](#3-request-flow--folder-responsibilities)
4. [PostgreSQL & Raw `pg` Guide](#4-postgresql--raw-pg-guide)
5. [Migrations (`node-pg-migrate`) & CI/CD](#5-migrations-node-pg-migrate--cicd)
6. [Docker & Local vs. Cloud Infra](#6-docker--local-vs-cloud-infra)
7. [Redis Deep Dive (`ioredis`)](#7-redis-deep-dive-ioredis)
8. [Auth, Cryptography & Email Delivery](#8-auth-cryptography--email-delivery)
9. [REST API, Validation (Zod) & Security](#9-rest-api-validation-zod--security)
10. [Gotchas & Quick Commands](#10-gotchas--quick-commands)

---

## 1. Progress & Project Structure

### Current Status

| Stage | Scope | Status |
| :--- | :--- | :--- |
| **Stage 0 — Foundation** | Express 5, TS, Winston logger, `AppError` + error middleware, Docker (`postgres` + `redis`), `pg` pool + startup check, `node-pg-migrate`, `users` table | ✅ Done |
| **Stage 1 — Identity Core** | `request-otp` ✅, `resend-otp` ✅, `verify-otp` ✅ · Next: `login`, Access+Refresh tokens (`refresh_tokens`), `authMiddleware`, `GET /me` | 🚧 In Progress |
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

### Concurrency & Race Conditions Cheat Sheet (Node.js + Postgres + Redis)

> **Concurrency ≠ Parallelism:** One Node.js process runs JS on **1 CPU core**, yet requests *still* race because every `await` yields the event loop and fires parallel queries across different `pg` pool connections! Never fix races with in-memory JS locks (they break across multiple replicas/containers).

| Scenario | Production Solution |
| :--- | :--- |
| **Duplicate row creation** (same email, PNR) | DB **`UNIQUE` constraint** + catch **`23505` → `409`** *(not `500`!)* |
| **Counter increment** (`attempts`, rate limit) | Atomic Redis **`HINCRBY` / `INCR`** or SQL `count = count + 1` *(avoid read→add→write Lost Update!)* |
| **Single-row state claim** (1 seat, 1 coupon) | Conditional `UPDATE ... WHERE id=$1 AND status='AVAILABLE' RETURNING *` (check `rowCount`) |
| **Multi-row check-then-write** (booking + seats) | Transaction + **`SELECT ... FOR UPDATE`** (pessimistic) or **`version`** column (optimistic) |
| **Duplicate payments / webhooks** | **Idempotency Key** (`UNIQUE` DB column or Redis `SET NX`) |

#### How Postgres Enforces `UNIQUE` Across Multiple CPU Cores

*(Naming: **Node.js app process** = your Express server; **Postgres worker process** = the OS process Postgres itself forks for each open TCP connection — Postgres docs call it a "backend process", NOT your Node app!)*

Even when 2 **Postgres worker processes** (handling Connection #1 and Connection #2) run on **2 different CPU cores** on the **Postgres server**, both share **1 RAM pool on the Postgres server (Shared Buffers)** and collide on the same **Unique B-Tree Index leaf page**:

```mermaid
sequenceDiagram
  participant A as PG Core 1 (PG Worker A - Conn 1, TXN 101)
  participant L as PG Shared Buffers (B-Tree Leaf Page Latch)
  participant B as PG Core 2 (PG Worker B - Conn 2, TXN 102)

  A->>L: Atomic CPU CAS lock (wins!)
  B->>L: Waits microseconds for latch
  A->>L: Inserts "a@b.com" (TXN 101) & releases latch
  B->>L: Acquires latch, sees "a@b.com" (TXN 101 in-progress)
  Note over B: Sleeps until TXN 101 finishes (does NOT guess!)
  A-->>B: TXN 101 COMMITs
  B-->>B: Throws 23505 unique_violation (if ROLLBACK, B inserts!)
```

- Hardware **atomic instructions (compare-and-swap / `CAS`)** guarantee only **1 CPU core** on the Postgres server can acquire the leaf page latch at the exact same nanosecond.
- Your **Node.js app** never touches Shared Buffers — it only sends SQL over TCP and receives either the row or `23505`.
- Different emails still insert in **parallel** on multiple Postgres cores — Postgres never locks the whole table for a `UNIQUE` check.

#### Why `await` Races Even on 1 CPU Core (Per-Request Scope vs. Shared Scope)

- Every HTTP request invokes `controller → service` as a **fresh function call** with its own paused **execution context / closure** (`req`, `res`, `pendingUser` live per request — separate snapshots, so 20 requests at `await getSignupPayload()` all hold stale `attempts: "0"` and overwrite Redis with `1`).
- **Rule:** *Every `await` breaks atomicity.* Always push read-modify-write counters to atomic ops (`HINCRBY`, `INCR`, SQL `count = count + 1`).
- **Reserve-First Pattern (check-then-act trap):** Even with `HINCRBY`, checking stale `pendingUser.attempts >= 5` *before* calling `HINCRBY` still lets a parallel burst of 50 requests all pass the check and test all 50 OTPs! Always **increment/reserve FIRST** (`const attempts = await hincrby(...)`), check the **atomic returned number** (`if (attempts > MAX_OTP_ATTEMPTS)` → `429`), **then** run `verifyOtpHash`. *(Same pattern for seats, wallets, coupons, and API rate limiters!)*
- **`HINCRBY` + `DEL` Zombie-Key Race (caught live!):** If Request A calls `DEL` on `attempts > 5` while Request B (which already passed `HGETALL`) hasn't called `HINCRBY` yet, Redis sees the key is gone and **`HINCRBY` recreates `{ attempts: "1" }` with NO TTL** — returning `1` and letting Request B sneak past the cap!
  - **Fix (simple):** Don't `DEL` on `attempts > 5` — leave the key at `6, 7, 8...` until the `300s` TTL expires (no zombie key, no reset to `1`, consistent `429`!).
  - **Fix (gold standard — Lua `EVAL`):** Check `EXISTS` + `HINCRBY` atomically inside one Redis Lua script (`if redis.call("EXISTS", KEYS[1]) == 0 then return -1 end; return redis.call("HINCRBY", KEYS[1], "attempts", 1)`). Closes even the TTL-expiry boundary!
- **Module-level ≠ per-request:** Variables *outside* a function (`pool`, `redis`, `logger`) are **shared across ALL requests** — great for singletons, catastrophic for request data (use **`AsyncLocalStorage`** if you ever need request-scoped context like `requestId` — think React Context for Node.js).

#### How to Reproduce & Verify Race Conditions Locally

- **Quick check (built-in Node.js `fetch` + `Promise.all`):** Fire 19 wrong OTPs + 1 valid OTP simultaneously against `POST /api/v1/auth/signup/verify-otp`.
  - **Before fix (check stale → verify → `hincrby`):** Valid OTP can slip through and create the user (`200`).
  - **After fix (`hincrby` → check `> 5` → verify):** Strictly 5 get `400`, remaining 15 (including valid OTP) get `429` + key wiped.
- **Scale/booking tests later:** Use **`k6`** (industry-standard load & concurrency testing tool) for `booking-service` double-booking tests (`100` concurrent VUs competing for 1 seat).

#### Node.js Execution Model: What Actually Uses Multiple Cores?

| Operation (IRCTC Example) | Runs On | Uses libuv Thread Pool? |
| :--- | :--- | :--- |
| **JS code** (Express, Zod, `createHmac`, JSON) | 1 Event Loop (main thread, 1 core) | No |
| **Network I/O** (`pg` queries, Redis, Resend HTTPS) | OS Kernel async sockets (`epoll` / `kqueue`) | **No** *(0 threads blocked)* |
| **Heavy / blocking native work** (`bcrypt`, `fs`, `zlib`, `dns.lookup`) | **libuv Thread Pool** (default `4` threads, multi-core) | **Yes** |
| **SQL query execution** (up to `max: 10` pool conns) | Postgres backend **OS processes** (multi-core) | N/A (inside Postgres) |

| Browser JS Concept | Node.js Equivalent |
| :--- | :--- |
| **Web APIs** (`fetch`, timers) | **OS Kernel** (`epoll`/`kqueue` for TCP: `pg`, Redis, HTTP) + **libuv pool** (`bcrypt`, `fs`, `zlib`, `dns.lookup`) |
| **DOM `onClick` handler** | **Express route handler** (`route → controller → service`) — never reboots the app |
| **Microtask queue** (`.then` / post-`await`) | **Microtask queue** (`process.nextTick` → Promise continuations) |
| **1 user clicking** | **Thousands of users** sharing `pool`, `redis`, DB & module scope |

> **Scale rule:** `pool max: 10` is **per Node instance** (protects Postgres RAM/CPU — 1 OS process per conn, NOT per query). `5 replicas × 10 = 50` Postgres connections (default `max_connections = 100`) — shrink per-pod `max` or put **PgBouncer** in front at scale. To spread JS across 4+ cores, run multiple Node containers/replicas behind a load balancer.

```mermaid
flowchart LR
  R["100 Concurrent\nHTTP Requests"] --> EL["Event Loop (1 core)\nJS, Zod, Express"]
  EL -. "bcrypt / fs / dns.lookup" .-> LU["libuv Pool (4 threads)\nparallel on free cores"]
  EL --> Q["pg.Pool Queue (Node RAM)\nReq 11..100 wait here\n(timeout: 5s)"]
  Q -->|"when conn frees"| C["10 TCP Connections\n(OS epoll/kqueue)"]
  C <--> BP["Postgres: 10 Backend\nOS Processes (1/conn)"]
  BP --> PC["OS Scheduler -> 2-4 DB Cores\n(time-sliced, NOT 10 cores needed)"]
```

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

## 7. Redis Deep Dive (`ioredis`)

### Singletons & Shared Redis Cluster

- **Module-level Singleton:** Node caches every module after its first `import` — `new Redis(...)`, `new Pool(...)`, `new Resend(...)`, and `logger` are created **once per Node process**. *(5 K8s replicas = 5 pools; never instantiate inside a controller/route.)*
- **Shared Redis across microservices:** Use **key prefixes** (`user:*`, `inventory:*`) — **never** DB indexes `/1`, `/2` (Redis Cluster mode only supports DB `0`).
- **Eviction policy matters at scale:** Split clusters by workload — caches want `allkeys-lru`, while OTPs/sessions/seat locks want **`noeviction`**.
- **Redis ACLs (`docker-compose.yml`):** Official `redis:7` images (both Debian & Alpine) have no built-in `REDIS_USER`/`REDIS_PASSWORD` env vars; configure ACLs via `command:`:
  - `--requirepass <admin_pass>` locks built-in `default` user.
  - `--user <name> on ">pass" "~*" "&*" "+@all"` creates a user (`~user:*` restricts to `user:*` keys in prod!).
  - Healthcheck must pass creds (`REDISCLI_AUTH=... redis-cli --user ... ping`) once auth is enabled.
- **URI protocol schemes:** `redis://` / `rediss://` (TLS), `postgresql://` — wire protocol names, not Docker image/service names.

### Key Namespacing (`<service>:<flow>:<purpose>:<id>`)

| Pattern | Why Plain `user:<email>` Fails |
| :--- | :--- |
| `user:signup:otp:<email>` (`TTL 300s`) | Every feature (`reset`, `cooldown`, `profile`) would overwrite the same flat key |
| `user:signup:cooldown:<email>` (`TTL 60s`) | Separate namespaces allow independent TTLs & collision-free coexistence |
| `user:reset:otp:<email>` (`TTL 300s`) | Colons render as collapsible folder trees in Redis GUIs |
| `user:profile:<email>` (`TTL 3600s`) | Enables least-privilege ACLs (`~user:*`) and safe `SCAN MATCH` |

### Storing Objects in Redis: String+JSON vs. Hash vs. RedisJSON

| Approach | Built into `redis:7-alpine`? | Atomic single-field update? | Best For |
| :--- | :--- | :--- | :--- |
| **String + `JSON.stringify`** (`SET`/`GET`) | ✅ Yes | ❌ No (read → parse → rewrite race) | Immutable blobs (train schedules, cached API responses) |
| **Hash** (`HSET`/`HGET`/`HINCRBY`) | ✅ Yes | ✅ **Yes** (`HINCRBY key attempts 1`) | **Flat mutable objects — our OTP signup pick!** *(Returns all values as strings.)* |
| **RedisJSON** (`JSON.SET`/`JSON.GET`) | ❌ No (Redis Stack / 8+) | ✅ Yes (sub-path updates) | Deeply nested JSON queried by path |

### Atomic Multi-Command Writes (`multi().exec()`)

```mermaid
flowchart LR
  Bad["hset() then await expire()"] --> Crash["Crash in between = immortal key (no TTL!)"]
  Good["multi().hset().expire().exec()"] --> Atomic["1 round-trip, atomic: both run or neither"]
```

- **OTP Expiry:** Email OTP → **`300s` (5 min)**; SMS OTP → `120–300s`. Share one constant so Redis TTL and email text stay in sync.
- **`SET key val EX 60 NX`:** Atomic cooldown/lock (`"OK"` if set, `null` if already exists; no `multi()` needed for `SET`).
- **`HGETALL` gotcha:** Returns **`{}`** (truthy!) when missing/expired, and all values are **strings** — check a required field (`user.email ? user : null`). Calling `redis.get()` on a Hash throws `WRONGTYPE`.
- **TTL behavior:** **`HSET` / `HINCRBY` preserve** existing TTL; **`SET`** wipes TTL unless `EX` or `KEEPTTL` is passed.
- **Deleting:** **`redis.del(key)`** deletes the whole key; **`redis.hdel(key, "field")`** deletes specific field(s) inside a Hash (calling `hdel(key)` alone throws wrong-arg error).
- **No `null` in Redis Hash:** Store optional `last_name` as `""` in Redis, then convert **`user.last_name || null`** (`||`, NOT `??`!) when inserting into Postgres so SQL gets real `NULL`.
- **Cooldown vs. Attempts vs. Gateway Rate Limiting:**
  - `user:signup:cooldown:<email>` (`60s` separate key) protects `request-otp` / `resend-otp` from email bombing & survives `otp` wipe after 5 wrong guesses (~5% extra RAM: ~100 bytes × 60s vs ~400 bytes × 300s).
  - `attempts` field inside `user:signup:otp:<email>` (atomic `HINCRBY`, max 5) protects **`verify-otp`** from brute-forcing the 6-digit code.
  - `api-gateway` rate limiting generalizes cooldown (`1 req/60s`) to `N req/window` per IP/user: Fixed Window (`INCR`+`EXPIRE`, 2× boundary burst), Sliding Window (`ZADD` / weighted), or **Token Bucket** (AWS/Stripe favorite).
- **Prod note:** Never run `KEYS *` in prod (blocks Redis's single main thread); use `SCAN`.

---

## 8. Auth, Cryptography & Email Delivery

### 1 Service → Multiple Transport Adapters

```mermaid
flowchart LR
  HTTP["Express Controller (req/res + Zod)"] --> Svc["auth.service.ts (Pure business logic)"]
  Kafka["Kafka Consumer (event schema -> DLQ)"] --> Svc
  CLI["CLI / Seed Script (argv)"] --> Svc
  Test["Unit Test (mock fixtures)"] --> Svc
  Svc --> Repo["repositories/ (Postgres + Redis)"]
  Svc --> Mail["utils/mailer.ts (Resend SDK)"]
```

- **Controller test:** Touches `req`, `res`, status codes, cookies, or headers? → **`controller`**. Feature rule regardless of HTTP? → **`service`**.
- **Kafka consumers still validate** incoming payloads against a shared contract schema — routing malformed "poison pill" events to a **DLQ**.

### 2-Step OTP Signup Flow

```mermaid
sequenceDiagram
  participant C as Client (UI / Mobile)
  participant A as user-service API
  participant R as Redis Hash (TTL 300s)
  participant DB as PostgreSQL
  participant E as Resend (HTTPS API)

  C->>A: POST /api/v1/auth/signup/request-otp (first_name, last_name?, email, password)
  A->>A: Zod validate + normalize email (use result.data, never raw req.body!)
  A->>R: Check cooldown (user:signup:cooldown:email)
  A->>DB: SELECT id FROM users WHERE email = $1
  DB-->>A: Not found (409 if exists)
  A->>A: crypto.randomInt OTP + bcrypt(password) + HMAC-SHA256(otp)
  A->>R: multi().hset(user:signup:otp:email, ...).expire(300).exec()
  A->>E: sendOtpMail(email, rawOtp) — delete Redis key if this fails!
  A->>R: SET user:signup:cooldown:email "1" EX 60
  A-->>C: 200 OK ("OTP sent")

  C->>A: POST /api/v1/auth/signup/verify-otp (email, otp)
  A->>A: Zod validate + normalize email
  A->>R: Fetch hash + atomic HINCRBY attempts (max 5)
  A->>A: crypto.timingSafeEqual(hmac(otp), storedOtpHash)
  A->>DB: INSERT INTO users ... RETURNING safe fields (catch 23505 -> 409)
  A->>R: DELETE user:signup:otp:email (single-use)
  A-->>C: 201 Created + JWT (httpOnly cookie for web)
```

### Hashing vs. Encryption & `bcrypt` vs. `HMAC-SHA256`

- **Hashing ≠ Encryption:** Hashing is **one-way** (blender analogy — knowing the algorithm, salt, and rounds doesn't let you reverse it; attackers can only guess-and-check). Encryption (AES-256) is **two-way** (encrypt ↔ decrypt with a key).
- **`bcrypt` hash anatomy:** `$2b$10$<22-char random salt><31-char hash>` — unique random salt is generated **per password** and embedded right in the stored string (same password twice = 2 completely different hashes; `bcrypt.compare` extracts the salt automatically).

| | **Password (`bcrypt`)** | **6-digit OTP (`HMAC-SHA256`)** |
| :--- | :--- | :--- |
| **Lifespan** | Lives forever in Postgres | Dies in **5 min** in Redis |
| **Speed / CPU** | **~100–300ms** (blocks libuv's 4 threads!) | **~0.01ms** (10,000× faster) |
| **Protection** | Slowness + per-user salt defeats offline GPU cracking | `OTP_SECRET` + 5-min TTL + max 5 attempts |
| **Verify** | `bcrypt.compare(plain, storedHash)` | Recompute HMAC + `crypto.timingSafeEqual` |

**HMAC Leak Matrix (6-digit OTP has only 900k values):**

| What leaks? | Can attacker recover OTP? |
| :--- | :--- |
| Only Redis (`otpHash`) | ❌ No (useless without `OTP_SECRET`) |
| Only `OTP_SECRET` | ❌ No (nothing to compare against) |
| **Both** Redis + `OTP_SECRET` | ✅ Yes (brute-forces 900k codes in <1s → keep secrets strictly out of Redis/Git!) |

*(Bonus: bind OTP to email via `.update(`${email}:${otp}`)` so hashes can't be swapped between Redis keys.)*

### Email Delivery: SMTP vs. HTTPS API / SDK

```text
Your Node app ──(1 HTTPS POST + API key)──► Resend / AWS SES ──(DNS MX lookup + SPF/DKIM + SMTP)──► User Inbox
```

| Provider | Free Tier | Notes |
| :--- | :--- | :--- |
| **Resend** *(our pick)* | **100/day** (3,000/mo) | Clean HTTPS SDK; returns `{ data, error }` (must check `if (error) throw`). With `onboarding@resend.dev`, can only send to your Resend signup email until a domain is verified. |
| **Brevo** | **300/day** | SMTP or API; adds small Brevo branding on free tier |
| **AWS SES** | Pay-as-you-go (pennies) | Enterprise/AWS production standard |
| **SendGrid** | ❌ Free tier retired (Jul 2025) | Paid plans after short trial |
| **Mailpit (Docker)** | Free local fake SMTP | Web inbox at `:8025` for testing fake addresses / E2E tests |

*(SMTP with `nodemailer` still works in prod — HTTPS SDKs just avoid multi-step handshakes, blocked SMTP ports, and cryptic error codes.)*

### Other Security & Production Decisions

| Topic | Decision / Rule |
| :--- | :--- |
| **Pending signup in Redis** | Keeps `users` 100% verified; auto-expires abandoned signups via TTL. *(Alternative for low-friction SaaS: insert user with `email_verified = false`.)* |
| **`confirm_password`** | UI-only typo check — never in API payload or DB. |
| **Client-side hashing** | **Never hash passwords in the browser** (**pass-the-hash** vulnerability + blocks algorithm upgrades). Send raw password in `POST` JSON over HTTPS; hash only on backend. Never log `req.body`. |
| **User enumeration** | `409` on Step 1 leaks registered emails (fine for v1 UX); high-security apps return generic `200` and privately email *"account exists"*. |
| **JWT delivery** | Web: `httpOnly; Secure; SameSite=Lax` cookie (XSS-safe). Mobile: JSON body → OS keychain. |

---

## 9. REST API, Validation (Zod) & Security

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

## 10. Gotchas & Quick Commands

### Common Gotchas Hit in This Repo
- **`nodemon` doesn't watch `.ts` files by default** → use **`tsx watch src/index.ts`** in `"dev"`.
- **Zod v4 email normalization order:** `z.email().trim().toLowerCase()` rejects leading/trailing spaces (`"  a@b.com  "`). Use **`z.string().trim().toLowerCase().pipe(z.email("..."))`**.
- **Zod `safeParse()` error is a lazy getter** → `console.dir(result)` shows `[Getter/Setter]`; log `result.error.issues` directly.
- **After `safeParse` succeeds, never read `req.body` again** — always use `result.data` (so transforms like `trim`/`toLowerCase` apply!).
- **`uuid()` from `"zod"` is a validator schema, NOT a UUID generator** — use `crypto.randomUUID()` from `"node:crypto"` when you actually need a random UUID.
- **Node REPL global `crypto` is Web Crypto API** (no `randomInt`/`createHmac`) → import `"node:crypto"` explicitly.
- **`exactOptionalPropertyTypes`:** off in `tsconfig.json` for ergonomics (`strict: true` doesn't include it), but still pass `last_name: user.last_name ?? ""` to `redis.hset`.
- **`bcrypt` silent 72-byte cap** → enforce `.max(72)` in Zod password rules.
- **Special char regex:** `[^A-Za-z0-9]` (`^` **inside** `[ ]`), not `^A-Za-z0-9`.
- **Passwords with `@` in connection URLs** → URL-encode `@` as `%40` (or avoid `@` locally).
- **`.gitignore` ignores only untracked files** → previously committed `node_modules/` or `.env` stay tracked until `git rm -r --cached ...`. **Never commit `.env` or API keys** (even free ones); commit `.env.example` instead.
- **SQL migration headers in `node-pg-migrate`** → must be singular **`-- Up Migration`** / **`-- Down Migration`** with `;` terminating every statement.
- **Database Client extension** hides/collapses `public` when only 1 schema exists; Redis lives under the separate **Service / NoSQL** sidebar view (right-click Activity Bar if hidden).
- **Winston `cause: {}` logging bug:** JS `Error` properties (`message`, `stack`, `name`) are non-enumerable, so `json()` logs raw `Error` objects as `{}`. Explicitly serialize `{ name, message, stack }` when `cause instanceof Error`.
- **Never fire-and-forget external calls** (`sendOtpMail` without `await`): unhandled rejections crash Node 15+, lie to users with `200`, and lose work on restarts. Always `await` direct calls (or `await` pushing to a durable queue like BullMQ/SQS/Kafka).
- **`.env` vs `constants.ts`:** `.env` = secrets + env-specific values (`PORT`, `DB_CONNECTION_STR`, `REDIS_URL`, `RESEND_API_KEY`, `OTP_SECRET`). `constants.ts` = business rules same across all envs (`MAX_OTP_ATTEMPTS = 5`, `OTP_TTL_SECONDS = 300`, `OTP_COOLDOWN_SECONDS = 60`, `BCRYPT_SALT_ROUNDS = 10`).
- **TypeScript tips hit here:** `z.pick()` + `.extend()` (not `.partial()`!) to reuse Zod schemas; `Omit<T, "a" | "b">` for derived DTOs; `as unknown as T` beats `as any` at untyped boundaries; `z.string().length(6).regex(/^\d+$/)` (not `z.number()`) preserves leading zeros in OTPs.
- **`EADDRINUSE` / debugger terminal:** Stop the normal `npm run dev` before starting `npm run dev` inside VS Code's JavaScript Debug Terminal (`lsof -i :3000` checks which PID owns the port).

### Daily Commands Cheat Sheet

```bash
# From irctc-backend/
docker compose up -d          # start / add new infra services without wiping existing ones
docker compose ps             # check health status
docker compose down           # stop containers (keeps postgres_data volume)
docker volume ls              # inspect Docker volumes (irctc-backend_postgres_data)

# Inspect Postgres & Redis directly
docker exec -it irctc-postgres psql -U nilesh0627 -d user_service -c "\d users"
docker exec -it irctc_redis redis-cli --user nilesh0627 -a <password>

# From user-service/
npm run dev                   # starts server with tsx watch
npm run migrate:up            # apply pending SQL migrations
npm run migrate:down          # rollback latest SQL migration
```
