import { OTP_COOLDOWN_SECONDS, OTP_TTL_SECONDS } from "../configs/constants.js";
import { pool } from "../configs/db.js";
import redis from "../configs/redis.js";
import { ConflictError } from "../utils/error.js";

export interface PendingSignup {
  first_name: string;
  last_name?: string;
  email: string;
  password_hash: string;
  otp_hash: string;
  attempts: number;
}

export interface FinalUser extends Omit<
  PendingSignup,
  "otp_hash" | "attempts" | "last_name"
> {
  last_name: string | null;
}

// Postgres
const findUserByEmail = async (email: string) => {
  const res = await pool.query("SELECT id from users where email= $1", [email]);
  return res.rows[0] ?? null;
};

const createUser = async (user: FinalUser) => {
  try {
    const res = await pool.query(
      "INSERT into users (first_name, last_name, email, password_hash) VALUES ($1, $2, $3, $4) RETURNING id, first_name, last_name, email, role, created_at",
      [user.first_name, user.last_name, user.email, user.password_hash],
    );
    return res.rows[0];
  } catch (err: unknown) {
    if (
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      err.code === "23505" // SQLSTATE : 23505, edge case handling in case of 2 verify otp requests happen at same time
    ) {
      throw new ConflictError("User already exists");
    }
    throw err;
  }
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

const updateSignupPayload = async (email: string, obj: Object) => {
  const key = `user:signup:otp:${email}`;
  await redis
    .multi()
    .hset(key, { ...obj })
    .exec();
};

const deleteSignupPayload = async (email: string) => {
  const key = `user:signup:otp:${email}`;
  return await redis.del(key);
};

const setSignupCooldown = async (email: string) => {
  const key = `user:signup:cooldown:${email}`;
  await redis.set(key, "1", "EX", OTP_COOLDOWN_SECONDS, "NX"); // "OK" if set, null if already active
};

const getSignupCooldownTtl = async (email: string) => {
  const key = `user:signup:cooldown:${email}`;
  return redis.ttl(key);
};

const increaseSignupAttempts = async (email: string) => {
  const key = `user:signup:otp:${email}`;
  return await redis.hincrby(key, "attempts", 1);
};
export {
  findUserByEmail,
  setSignupPayload,
  setSignupCooldown,
  getSignupCooldownTtl,
  getSignupPayload,
  updateSignupPayload,
  createUser,
  deleteSignupPayload,
  increaseSignupAttempts,
};
