```text
irctc-backend/            ← Monorepo root (holds multiple services + shared docker-compose.yml)
├── docker/
│   └── init_dbs.sql      ← Creates logical DBs per service on Postgres first boot
├── docker-compose.yml    ← Shared local infra (Postgres now; Redis/Kafka later)
└── user-service/         ← One microservice (identity, auth & user profile only)
    ├── migrations/       ← Timestamped raw SQL migrations (node-pg-migrate)
    ├── src/
    │   ├── index.ts      ← 🚀 Entry point (DB startup check + app.listen)
    │   ├── app.ts        ← ⚙️ Express app config & middlewares
    │   ├── configs/      ← 🔧 env, logger, redis, db (pg Pool)
    │   ├── routes/       ← 🛣️ API endpoints
    │   ├── controllers/  ← 🎯 Request handlers
    │   ├── services/     ← 🧠 Business logic
    │   ├── repositories/ ← 💾 SQL / DB access
    │   ├── schemas/      ← ✅ Input validation
    │   ├── middlewares/  ← 🔁 Reusable logic
    │   ├── types/        ← 📘 TypeScript types
    │   ├── kafka/        ← 📨 Event producer/consumer
    │   └── utils/        ← 🛠️ Helper functions
    ├── .env              ← 🔐 Secrets (do NOT commit)
    ├── tsconfig.json     ← TypeScript config (ESM/nodenext, verbatimModuleSyntax)
    └── package.json      ← Dependencies & scripts
```

---

## Learning Notes (Backend & Interview Reference)

### 1. Why Raw `pg` for `user-service`?

- `user-service` is the first real Postgres service (~2–4 tables), making raw `pg` ideal for learning pools, parameterized SQL, constraints, transactions, and Postgres error codes without ORM magic hiding them.
- Future larger services (`booking`, `inventory`) can adopt **Drizzle** on top of `pg`, while still using raw SQL for row locking (`FOR UPDATE`) and performance tuning (`EXPLAIN ANALYZE`).

### 2. `pg` (`node-postgres`) Essentials

- **`Client` vs. `Pool`:**
  - Opening a Postgres connection runs a TCP/TLS + auth handshake and **forks a dedicated OS process** in Postgres with RAM overhead.
  - `new Client()` = 1 single connection (fine for one-off scripts, bad for Express APIs).
  - `new Pool({ max })` = reusable bucket of connections, capped at `max`.
  - **`pool.query(...)`** borrows a connection, runs **1 auto-committed query**, and **auto-releases** it.
  - **`pool.connect()`** pins **1 `client`** for **multi-query transactions** (`BEGIN` … `COMMIT` / `ROLLBACK`). Every query inside must use **`client.query(...)`** (never `pool.query(...)`), and **`client.release()` must run in `finally`** to avoid leaking connections and hanging the server.
- **Lazy Pool & Startup Ping:**
  - `new Pool(...)` opens **0 connections**—it only creates a JS object in memory.
  - `connectToDB()` runs `SELECT NOW()` **before** `app.listen(...)` so bad credentials or a stopped DB fail immediately at boot instead of on the first user request.
  - Call `process.exit(1)` on startup failure so Docker/K8s/PM2 know the service crashed (exit `0` = clean stop).
- **Pool Timeouts:**
  - `idleTimeoutMillis`: closes unused idle connections in the pool after N ms to free Postgres RAM/slots.
  - `connectionTimeoutMillis`: fails if `pg` cannot **acquire** a connection within N ms (DB unreachable or all `max` connections busy). Does **not** cancel an already-running slow SQL query (use Postgres `statement_timeout` for that).
  - `pool.on("error", ...)`: catches errors on _idle_ pooled connections so Node doesn't crash on an unhandled error event.
- **Multi-Query Transaction Scenarios:**
  - Mid-way failure → `ROLLBACK` in `catch`, rethrow, `release()` in `finally`.
  - Single conditional write (e.g. claim a seat) → atomic `UPDATE ... WHERE status = 'AVAILABLE' RETURNING *` (no explicit `BEGIN`/`COMMIT` needed).
  - Concurrent double-booking → `SELECT ... FOR UPDATE` inside a transaction.
  - Optional step failure → `SAVEPOINT sp1` / `ROLLBACK TO SAVEPOINT sp1`.
  - Deadlock (`40P01`) / serialization failure (`40001`) → retry the transaction a few times; lock rows in a consistent order (`ORDER BY id`) to avoid deadlocks.
  - External APIs / emails / Kafka → **never call inside a DB transaction** (holds DB locks while waiting).
- **Query Safety & Conventions:**
  - Always use parameterized queries (`$1, $2, ...`) — never string interpolation (prevents SQL injection).
  - Use `RETURNING` on `INSERT`/`UPDATE`/`DELETE` (only select safe columns—never return `password_hash`).
  - TypeScript generics on `pool.query<Row>(...)` are **compile-time only** (no runtime validation).
  - Common Postgres error codes: `23505` unique violation (`409`), `23503` FK violation (`400`), `23502` NOT NULL (`400`), `22P02` invalid syntax/UUID (`400`).
- **What ORMs (Prisma/Drizzle) Still Leave to You:**
  - Pool sizing (`max`), `pool.on("error")`, using `tx` (not global `db`) inside transactions, graceful shutdown (`pool.end()`), keeping transactions short, and concurrency/locking design.
- **TS Config Notes in This Repo:**
  - `"module": "nodenext"` → local imports end in `.js` (e.g. `./env.js`).
  - `"verbatimModuleSyntax": true` → type-only imports use `type` (e.g. `import { Pool, type PoolClient } from "pg"`).
- **Schema Design Choices (`users` table):**
  - `UUID` (`gen_random_uuid()`) over auto-increment `SERIAL` → safe to expose in URLs/JWTs (no enumeration/count leak) and globally unique across microservices.
  - `TEXT` over `VARCHAR(255)` → identical performance in Postgres; enforce business length limits in validation (e.g. Zod) unless it's a hard DB invariant.
  - `UNIQUE` on `email` → app-level _"does email exist?"_ checks have a race condition under concurrent signups; the DB constraint guarantees uniqueness atomically (`23505`).
  - `CHECK (role IN (...))` over Postgres `ENUM` → simpler and easier to alter in migrations.
  - `TIMESTAMPTZ` over bare `TIMESTAMP` → always store timezone-aware UTC timestamps.
- **Validation Layers (Defense in Depth):**
  - **Zod (API layer):** Runs first—validates HTTP input shapes/formats (email format, password length, trimming), gives TS types via `z.infer`, returns clean `400` errors before hitting the DB.
  - **Postgres constraints (DB layer):** Last line of defense—enforces invariants Zod *cannot* (`UNIQUE` under concurrent writes, `FOREIGN KEY`, `NOT NULL`, `CHECK`) even if data enters outside the API.

### 3. Migrations (`node-pg-migrate`) & CI/CD

- **Why `node-pg-migrate` (instead of manual `docker exec` or ad-hoc SQL runs):**
  - Timestamped `.sql` files (avoids merge collisions like two devs creating `002_*.sql`).
  - Tracks applied migrations in `pgmigrations`, runs each inside a transaction, uses advisory locks so concurrent startups don't race, and supports `up`/`down` rollbacks.
  - Still 100% pure SQL (uses `-- Up Migration` / `-- Down Migration` comments).
- **Scripts in `package.json`:**
  - `npm run migrate:create <name>` — generates a timestamped `.sql` file in `migrations/`.
  - `npm run migrate:up` — applies pending migrations.
  - `npm run migrate:down` — rolls back the latest migration.
  - `--database-url-var=DB_CONNECTION_STR` passes the **env var name** (not value); `node-pg-migrate` auto-loads `.env` via `dotenv` and reads `process.env.DB_CONNECTION_STR`. _(Note: `package.json` is strict JSON, so `//` comments aren't allowed—keep notes here!)_
- **Why `devDependencies` (`-D`):** Migrations are a CLI step run in dev/CI/CD, not imported by the running Express app. (Only move to `dependencies` if running migrations from a slim prod container built with `--omit=dev`.)
- **CI/CD Step:** Run migrations in the **Deploy** step (right _before_ rolling out new containers)—**never** in the Build step (build once, promote everywhere; build runners shouldn't hold prod DB credentials).
- **Backward Compatibility:** During rolling deploys, old code briefly runs against the new schema → use **expand-and-contract** (add new column → deploy → backfill → drop old column in a later deploy).
- **Why `CREATE DATABASE` does NOT belong in migrations:**
  1. Chicken-and-egg: `node-pg-migrate` connects _to_ `user_service` before reading any migration file.
  2. Postgres forbids `CREATE DATABASE` inside a `BEGIN`/`COMMIT` transaction block (and `node-pg-migrate` wraps migrations in transactions).
  3. Least privilege: infra (`init_dbs.sql` locally, Terraform/IaC in prod) creates the DB and user; app migrations only manage tables/indexes inside it.

### 4. Microservices & Database Architecture

- **One RDS/Postgres instance, logical DB per service:**
  - Local dev uses one `postgres` container with `docker/init_dbs.sql` creating separate DBs (`user_service`, `booking_service`, ...). ORMs (Drizzle/Prisma) create **tables**, never the **database** itself.
  - In production, startups often start with **1 RDS instance + 1 logical DB + 1 least-privilege DB user per service**. High-scale/compliance-critical services (`booking`, `payment`) later split onto dedicated RDS instances just by migrating the DB and changing `DATABASE_URL`.
- **Schema:** Use the default **`public`** schema inside each service's own DB (no custom schemas needed when each service already has its own DB).
- **No cross-service DB queries/JOINs:**
  - Separate DBs physically block normal cross-DB queries (unlike multiple schemas in 1 DB, which allow cross-schema joins unless restricted via `GRANT`/`REVOKE`).
  - _Within_ one service's DB, normal SQL `JOIN`s are good and fast.
  - _Across_ services, use:
    1. **ID + JWT claims** (`user_id` stored as plain UUID, no cross-DB FK)
    2. **Sync API call (REST/gRPC)** for live authoritative data (e.g. `booking` → `inventory` to hold a seat)
    3. **Snapshots at write time** for historical records (e.g. booked fare & passenger name on a PNR)
    4. **Kafka events + small local read copy** for async/read-heavy flows (e.g. `notification`, `search`)
    5. **API Gateway / BFF composition** for UI screens combining multiple services
- **Service Order (Working → Secure → Connected → Scalable):**
  - Stage 0: Foundation (Express, logger, error middleware, Postgres) → Stage 1: Identity Core (`register` → `login` → `authMiddleware` → `/me`) → Stage 2: Profile / Saved Passengers → Stage 3: Auth Hardening (refresh tokens, logout, Redis rate limit, OTP/reset) → Stage 4: Kafka events & gateway integration.

### 5. Docker & Local Dev Notes

- **`volumes:` syntax (`source:destination`, no spaces after `:`):**
  - `postgres_data:/var/lib/postgresql/data` → **named volume** (data persists across restarts; `docker compose down` keeps it, `down -v` wipes it).
  - `./docker/init_dbs.sql:/docker-entrypoint-initdb.d/init_dbs.sql:ro` → **bind mount** into Postgres's hardcoded first-boot folder (runs **only** when volume is empty; `:ro` = read-only).
- **`healthcheck`:** `test: ["CMD-SHELL", "pg_isready -U nilesh0627 -d postgres"]` verifies Postgres accepts connections before dependent containers start (`depends_on: condition: service_healthy`).
- **Hostnames (`localhost` vs `postgres`):**
  - Running on Mac (`npm run dev`, Database Client, `psql`) → `localhost:5432`.
  - Running inside Docker Compose → `postgres:5432` (the Compose service name).
- **`DATABASE_URL` password gotcha:** Avoid raw `@` in passwords inside URLs (or URL-encode `@` as `%40`).
- **Local Dev Loop:** Run infra (Postgres, later Redis/Kafka) in Docker Compose and the service you're actively coding via `npm run dev` (zero rebuilds when adding packages; containerize each service once its core flow works).
- **Cloud DBs (Neon / RDS):** Same `pg` + `DATABASE_URL` code—only swap the env var (and SSL config) on deploy. Use Docker locally and Neon/RDS for deployment.
- **Git hygiene:** `node_modules/.package-lock.json` is an internal npm file (normal on disk, should never be committed). Previously committed `node_modules/` or `.env` stay tracked until `git rm -r --cached ...`.
- **macOS Docker:** Containers need a Linux kernel, so macOS runs them via a hidden Linux VM (**OrbStack** or **Docker Desktop**—identical `docker`/`docker compose` commands).
