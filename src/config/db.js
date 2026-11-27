
import mongoose from "mongoose";

/**
 * Connects to MongoDB Atlas while caching the connection promise globally so
 * serverless environments (like Vercel) reuse pooled connections across invocations.
 */
const connectDB = async () => {
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  const mongoURI = process.env.MONGODB_URI;
  if (!mongoURI) {
    throw new Error("MONGODB_URI is missing in environment variables");
  }

  if (!globalThis.__muktivaMongoosePromise) {
    globalThis.__muktivaMongoosePromise = mongoose
      .connect(mongoURI, {
        serverSelectionTimeoutMS: 10000,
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
