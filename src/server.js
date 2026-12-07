/**
 * Backend Entry Point
 * Separates server startup (network + DB lifecycle) from app.js (Express middleware & routes)
 * so app.js can be imported cleanly in automated tests without binding a port.
 */
const http = require('http');
const app = require('./app');
const env = require('./config/env');
const { connectDB, disconnectDB } = require('./config/db');
const {
  initSocketServer,
  closeSocketServer,
} = require('./services/socket/socket.service');
const logger = require('./utils/logger');

let server = null;
let isShuttingDown = false;

/**
 * Gracefully stop accepting new requests, finish active HTTP connections,
 * and close MongoDB before exiting when Ctrl+C (SIGINT) or a container stop (SIGTERM) arrives.
 */
const gracefulShutdown = async (signal) => {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.info(`Received ${signal}. Starting graceful shutdown...`);

  // Safety net: force exit after 10 seconds if a connection hangs indefinitely.
  const forceExitTimer = setTimeout(() => {
    logger.error('Graceful shutdown timed out. Forcing exit.');
    process.exit(1);
  }, 10000);
  forceExitTimer.unref();

  try {
    await closeSocketServer();

    if (server) {
      await new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      logger.info('HTTP server closed.');
    }

    await disconnectDB();
    clearTimeout(forceExitTimer);
    logger.info('Shutdown complete.');
    process.exit(0);
  } catch (error) {
    logger.error('Error during graceful shutdown', { message: error.message });
    process.exit(1);
  }
};

const startServer = async () => {
  // Connect to MongoDB if configured (non-fatal if unreachable so /api/health still responds).
  await connectDB();

  server = http.createServer(app);
  // Attach Socket.IO onto the same HTTP server so REST and WebSockets share port 5000.
  initSocketServer(server);

  server.listen(env.port, () => {
    logger.info(`NeuralForge AI backend listening on http://localhost:${env.port}`, {
      environment: env.nodeEnv,
      corsOrigins: env.corsOrigins,
      geminiConfigured: Boolean(env.geminiApiKey),
      geminiModel: env.geminiModel,
    });
  });

  server.on('error', (error) => {
    logger.error('HTTP server failed to start', { message: error.message });
    process.exit(1);
  });
};

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled Promise Rejection', {
    message: reason instanceof Error ? reason.message : String(reason),
  });
});

process.on('uncaughtException', (error) => {
  logger.error('Uncaught Exception', { message: error.message, stack: error.stack });
  gracefulShutdown('uncaughtException');
});

startServer();
