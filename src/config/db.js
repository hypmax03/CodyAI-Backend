// Mongoose is the ODM (Object Data Modeling) library that connects Node.js to MongoDB
// and lets us define structured schemas for our collections.
const mongoose = require('mongoose');
const env = require('./env');
const logger = require('../utils/logger');

let lastErrorMessage = null;
let listenersBound = false;

// Mongoose tracks connection progress with numeric codes 0-3; we map them to readable labels.
const READY_STATE_LABELS = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
};

// Attach Mongoose lifecycle event listeners once so reconnects or drops are logged clearly.
const bindConnectionListeners = () => {
  if (listenersBound) return;
  listenersBound = true;

  mongoose.connection.on('connected', () => {
    lastErrorMessage = null;
    logger.info('MongoDB connected successfully', {
      database: mongoose.connection.name,
      host: mongoose.connection.host,
    });
  });

  mongoose.connection.on('error', (error) => {
    lastErrorMessage = error.message;
    logger.error('MongoDB connection error', { message: error.message });
  });

  mongoose.connection.on('disconnected', () => {
    logger.warn('MongoDB disconnected');
  });
};

/**
 * Connect to MongoDB using MONGODB_URI from backend/.env.
 * Design choice: Instead of crashing the entire server if MongoDB is temporarily offline,
 * we catch the error, log a redacted message, and let GET /api/health report the outage.
 */
const connectDB = async () => {
  if (!env.mongodbUri) {
    logger.warn('MONGODB_URI is not set. Skipping MongoDB connection on startup.');
    return { connected: false, configured: false };
  }

  bindConnectionListeners();

  try {
    logger.info('Connecting to MongoDB...', {
      // Never log raw database usernames/passwords; redact them first.
      uri: logger.redactUriCredentials(env.mongodbUri),
    });

    await mongoose.connect(env.mongodbUri, {
      // Fail within 5 seconds if MongoDB is unreachable instead of hanging startup for 30s.
      serverSelectionTimeoutMS: 5000,
    });

    return { connected: true, configured: true };
  } catch (error) {
    lastErrorMessage = error.message;
    logger.error('Failed to connect to MongoDB', {
      uri: logger.redactUriCredentials(env.mongodbUri),
      message: error.message,
    });
    return { connected: false, configured: true, error: error.message };
  }
};

/**
 * Gracefully close the MongoDB connection during server shutdown so in-flight writes finish cleanly.
 */
const disconnectDB = async () => {
  if (mongoose.connection.readyState === 0) {
    return;
  }
  await mongoose.connection.close();
  logger.info('MongoDB connection closed gracefully.');
};

/**
 * Return non-sensitive MongoDB connection health metadata for the dashboard and /api/health.
 */
const getDatabaseStatus = () => {
  const readyState = mongoose.connection.readyState;
  return {
    configured: Boolean(env.mongodbUri),
    status: env.mongodbUri ? READY_STATE_LABELS[readyState] || 'unknown' : 'not_configured',
    readyState,
    name: readyState === 1 ? mongoose.connection.name : null,
    lastError: lastErrorMessage,
  };
};

module.exports = {
  connectDB,
  disconnectDB,
  getDatabaseStatus,
};
