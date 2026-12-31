import { OTP_COOLDOWN_SECONDS, OTP_TTL_SECONDS } from "../configs/constants.js";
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
  await redis.multi().hset(key, user).expire(key, OTP_TTL_SECONDS).exec();
};

const getSignupPayload = async (email: string) => {
  const user = await redis.hgetall(`user:signup:otp:${email}`);
  return user.email ? user : null;
};

const updateSignupPayload = async (
  email: string,
  field: keyof PendingSignup,
  newValue: string,
) => {
  const key = `user:signup:otp:${email}`;
  await redis
    .multi()
    .hset(key, { [field]: newValue, attempts: 0 })
    .expire(key, OTP_TTL_SECONDS)
    .exec();
};

const setSignupCooldown = async (email: string) => {
  const key = `user:signup:cooldown:${email}`;
  await redis.set(key, "1", "EX", OTP_COOLDOWN_SECONDS, "NX"); // "OK" if set, null if already active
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
  getSignupPayload,
  updateSignupPayload,
};
