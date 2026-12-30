import pkg from "../../package.json" with { type: "json" };

const config = {
  SERVICE_NAME: pkg.name,
  PORT: Number(process.env.PORT) || 4000,
  NODE_ENV: process.env.NODE_ENV || "development",
  LOG_LEVEL: process.env.LOG_LEVEL || "info",
  ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS?.split(",") || [],
  REDIS_URL: process.env.REDIS_URL,
  DB_CONNECTION_STR: process.env.DB_CONNECTION_STR,
  MAX_DB_POOL_SIZE: process.env.MAX_DB_POOL_SIZE || 10,
  RESEND_API_KEY: process.env.RESEND_API_KEY,
  EMAIL_FROM: process.env.EMAIL_FROM,
  OTP_SECRET: process.env.OTP_SECRET,
};

export default config;
