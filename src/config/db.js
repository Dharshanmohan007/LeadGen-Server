import mongoose from "mongoose";

const attachConnectionListeners = () => {
  if (globalThis.__muktivaMongooseListenersAttached) return;
  globalThis.__muktivaMongooseListenersAttached = true;

  mongoose.connection.on("disconnected", () => {
    globalThis.__muktivaMongoosePromise = null;
  });

  mongoose.connection.on("error", () => {
    globalThis.__muktivaMongoosePromise = null;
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
        console.log(`MongoDB Connected: ${connection.connection.host}`);
        return connection;
      })
      .catch((error) => {
        globalThis.__muktivaMongoosePromise = null;
        console.error("MongoDB Connection Failed:", error.message);
        throw error;
      });
  }

  return globalThis.__muktivaMongoosePromise;
};

export default connectDB;
