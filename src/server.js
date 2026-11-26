import dotenv from "dotenv";
import dns from "node:dns";

dotenv.config();

// Use Google DNS for MongoDB SRV resolution
dns.setServers(["8.8.8.8"]);

import app from "./app.js";
import connectDB from "./config/db.js";

const PORT = process.env.PORT || 5000;

const startServer = async () => {
  try {
    // Connect MongoDB first
    await connectDB();

    // Start Express server after DB connection
    app.listen(PORT, () => {
      console.log(`LoanFlow Server running on port ${PORT}`);
      console.log(`Environment: ${process.env.NODE_ENV}`);
    });

  } catch (error) {
    console.error("Server startup failed:", error.message);
    process.exit(1);
  }
};

startServer();