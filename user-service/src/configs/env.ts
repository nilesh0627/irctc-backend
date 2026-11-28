import pkg from "../../package.json" with { type: "json" };

const config = {
  SERVICE_NAME: pkg.name,
  PORT: Number(process.env.PORT) || 4000,
  NODE_ENV: process.env.NODE_ENV || "development",
  LOG_LEVEL: process.env.LOG_LEVEL || "info",
  ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS?.split(",") || [],
  REDIS_URL: process.env.REDIS_URL,
};

export { config };
