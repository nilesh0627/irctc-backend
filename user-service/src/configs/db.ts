import { Pool } from "pg";
import config from "./env.js";
import logger from "./logger.js";

const pool = new Pool({
  connectionString: config.DB_CONNECTION_STR,
  max: Number(config.MAX_DB_POOL_SIZE),
  idleTimeoutMillis: 30_000, // close unused idle connection from pool after 30secs, frees RAM & connection slots on Postgres
  connectionTimeoutMillis: 5_000, // throws a timout error if pg can't get connection within 5 sec, may be due to postgres is down or all max: 10 pool connections are busy and none freed up within 5 secs
});

pool.on("error", (err) => {
  logger.error("Unexpected PostgreSQL pool error", { message: err.message });
});

const connectToDB = async () => {
  await pool.query("SELECT NOW()");
  logger.info("PostgreSQL connected");
};

export { pool, connectToDB };
