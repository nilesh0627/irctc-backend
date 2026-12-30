import { Redis } from "ioredis";
import config from "../configs/env.js";
import logger from "./logger.js";

const redis = new Redis(config.REDIS_URL!, {
  retryStrategy: (times: number) => {
    return Math.min(times * 50, 2000);
  },
  maxRetriesPerRequest: 3,
});

redis.on("connect", () => {
  logger.info("Redis TCP Connection established");
});

redis.on("error", (err) => {
  logger.error("Redis Connection error", { message: err.message });
});

export default redis;
