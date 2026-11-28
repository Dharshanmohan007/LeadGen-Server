import dotenv from "dotenv";
import dns from "node:dns";

dotenv.config();

// Use Google DNS for MongoDB SRV resolution in local development
dns.setServers(["8.8.8.8"]);

import app from "./app.js";
import connectDB from "./config/db.js";
import { assertValidEnv } from "./config/env.js";
import logger, { redactSensitiveText } from "./utils/logger.js";

const startServer = async () => {
  try {
    const envCheck = assertValidEnv();
    const port = envCheck.summary.port;

    // Connect MongoDB first
    await connectDB();

    // Start Express server after env validation and DB connection
    app.listen(port, () => {
      logger.info(
        {
          port,
          environment: envCheck.summary.nodeEnv,
        },
        "LoanFlow server started"
      );
    });
  } catch (error) {
    logger.error(
      {
        errorCode: error?.code || "STARTUP_FAILED",
        errMessage: redactSensitiveText(error?.message),
      },
      "Server startup failed"
    );
    process.exit(1);
  }
};

startServer();