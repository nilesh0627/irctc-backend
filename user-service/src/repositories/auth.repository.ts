import { pool } from "../configs/db.js";
import redis from "../configs/redis.js";

export interface PendingSignup {
  first_name: string;
  last_name?: string;
  email: string;
  password_hash: string;
  otp_hash: string;
  attempts: number;
}

// Postgres
const findUserByEmail = async (email: string) => {
  const res = await pool.query("SELECT id from users where email= $1", [email]);
  return res.rows[0] ?? null;
};

// Redis
const setSignupPayload = async (user: PendingSignup) => {
  const key = `user:signup:otp:${user.email}`;
  await redis.multi().hset(key, user).expire(key, 300).exec();
};

const setSignupCooldown = async (email: string) => {
  const key = `user:signup:cooldown:${email}`;
  await redis.set(key, "1", "EX", 60, "NX"); // "OK" if set, null if already active
};

const getSignupCooldownTtl = async (email: string) => {
  const key = `user:signup:cooldown:${email}`;
  return redis.ttl(key);
};
export {
  findUserByEmail,
  setSignupPayload,
  setSignupCooldown,
  getSignupCooldownTtl,
};
