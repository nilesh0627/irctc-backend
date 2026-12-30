import { pool } from "../configs/db.js";
import redis from "../configs/redis.js";

// Postgres
const findUserByEmail = async (email: string) => {
  const res = await pool.query("SELECT id from users where email= $1", [email]);
  return res.rows[0] ?? null;
};

// Redis

export { findUserByEmail };
