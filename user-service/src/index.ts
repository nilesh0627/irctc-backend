import "dotenv/config";
import { app } from "./app.js";
import config from "./configs/env.js";
import logger from "./configs/logger.js";
import { connectToDB } from "./configs/db.js";

const startServer = async () => {
  await connectToDB();
  app.listen(config.PORT, () => {
    logger.info(`app started listening ${config.PORT}`);
  });
};

startServer().catch((err) => {
  logger.error("Failed to start server", { message: err.message });
  process.exit(1); // immediately stops the node.js process and returns exit code 1 to OS, 1 means stopped due to failure
});
