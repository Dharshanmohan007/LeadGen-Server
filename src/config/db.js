import mongoose from "mongoose";
import logger, { redactSensitiveText } from "../utils/logger.js";

const attachConnectionListeners = () => {
  if (globalThis.__muktivaMongooseListenersAttached) return;
  globalThis.__muktivaMongooseListenersAttached = true;

  mongoose.connection.on("disconnected", () => {
    globalThis.__muktivaMongoosePromise = null;
    logger.warn("MongoDB connection disconnected");
  });

  mongoose.connection.on("error", (error) => {
    globalThis.__muktivaMongoosePromise = null;
    logger.error(
      { errMessage: redactSensitiveText(error?.message) },
      "MongoDB connection error"
    );
  });
};

/**
 * Connects to MongoDB Atlas while caching the connection promise globally so
 * serverless environments (like Vercel) reuse pooled connections across invocations.
 */
const connectDB = async () => {
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  const mongoURI = process.env.MONGODB_URI?.trim();
  if (!mongoURI) {
    const configError = new Error("MONGODB_URI is missing in environment variables");
    configError.code = "DB_CONFIG_MISSING";
    throw configError;
  }

  attachConnectionListeners();

  if (!globalThis.__muktivaMongoosePromise) {
    globalThis.__muktivaMongoosePromise = mongoose
      .connect(mongoURI, {
        serverSelectionTimeoutMS: 10000,
        socketTimeoutMS: 45000,
        maxPoolSize: 10,
      })
      .then((connection) => {
        logger.info(
          { host: connection.connection.host },
          "MongoDB connected"
        );
        return connection;
      })
      .catch((error) => {
        globalThis.__muktivaMongoosePromise = null;
        logger.error(
          {
            errName: error?.name,
            errMessage: redactSensitiveText(error?.message),
          },
          "MongoDB connection failed"
        );
        throw error;
      });
  }

  return globalThis.__muktivaMongoosePromise;
};

export default connectDB;
