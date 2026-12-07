/**
 * Socket.IO Real-Time Service
 * Attaches a WebSocket/Socket.IO server to our existing Express HTTP server.
 * Security:
 * - Every socket connection must pass JWT verification (HttpOnly cookie or auth token).
 * - Clients can only join project rooms ("project:<id>") they own (or if Admin).
 * - Events are emitted ONLY to the authorized project room, never broadcast globally.
 */
const { Server } = require('socket.io');
const mongoose = require('mongoose');
const env = require('../../config/env');
const logger = require('../../utils/logger');
const { Project } = require('../../models');
const { AUTH_COOKIE_NAME, parseCookies } = require('../../utils/cookies');
const { verifyUserFromToken } = require('../../middleware/auth.middleware');
const AppError = require('../../utils/AppError');

let io = null;

/**
 * Build the Socket.IO room name for a specific project.
 *
 * @param {string} projectId - MongoDB ObjectId string of the project.
 * @returns {string} Room identifier (e.g., "project:675...").
 */
const getProjectRoomName = (projectId) => `project:${String(projectId)}`;

/**
 * Extract a JWT from the Socket.IO handshake cookies or auth payload.
 *
 * @param {import('socket.io').Socket} socket - Incoming Socket.IO connection.
 * @returns {string|null} Extracted JWT token or null if none provided.
 */
const extractSocketToken = (socket) => {
  const cookies = parseCookies(socket.handshake?.headers?.cookie);
  if (cookies[AUTH_COOKIE_NAME]) {
    return cookies[AUTH_COOKIE_NAME];
  }

  if (socket.handshake?.auth?.token) {
    return String(socket.handshake.auth.token).trim();
  }

  const authHeader = socket.handshake?.headers?.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }

  return null;
};

/**
 * Socket.IO handshake middleware: authenticates every incoming socket before connecting.
 * Unauthenticated or expired tokens are rejected immediately.
 *
 * @param {import('socket.io').Socket} socket - Connecting socket instance.
 * @param {(err?: Error) => void} next - Socket.IO middleware continuation callback.
 */
const verifySocketAuth = async (socket, next) => {
  try {
    const token = extractSocketToken(socket);
    const user = await verifyUserFromToken(token);
    socket.data.user = user;
    return next();
  } catch (error) {
    logger.warn('Rejected unauthenticated Socket.IO connection', {
      reason: error.code || error.message,
    });
    return next(new Error(error.message || 'Authentication failed.'));
  }
};

/**
 * Verify that the requested project exists and is owned by the socket user (or Admin).
 *
 * @param {string} projectId - Project ID requested by the client.
 * @param {object} user - Authenticated User attached to socket.data.user.
 * @returns {Promise<import('mongoose').Document>} Authorized minimal project document.
 */
const authorizeProjectRoom = async (projectId, user) => {
  if (!projectId || !mongoose.Types.ObjectId.isValid(projectId)) {
    throw new AppError('Invalid project identifier.', 400, 'VALIDATION_ERROR');
  }

  const project = await Project.findById(projectId).select('owner name');
  if (!project) {
    throw new AppError('Project not found.', 404, 'PROJECT_NOT_FOUND');
  }

  const isOwner = project.owner.toString() === user._id.toString();
  const isAdmin = user.role === 'admin';
  if (!isOwner && !isAdmin) {
    throw new AppError(
      'You do not have permission to subscribe to this project.',
      403,
      'FORBIDDEN'
    );
  }

  return project;
};

/**
 * Handle a client's request to join a project-specific room after verifying ownership.
 *
 * @param {import('socket.io').Socket} socket - Authenticated client socket.
 * @param {object} payload - Event payload containing { projectId }.
 * @param {Function} [ack] - Optional Socket.IO acknowledgement callback.
 */
const handleJoinProjectRoom = async (socket, payload, ack) => {
  const sendAck = typeof ack === 'function' ? ack : () => {};

  try {
    const projectId = payload?.projectId;
    const project = await authorizeProjectRoom(projectId, socket.data.user);
    const roomName = getProjectRoomName(project._id);

    await socket.join(roomName);
    sendAck({
      success: true,
      room: roomName,
      projectId: project._id.toString(),
    });
  } catch (error) {
    sendAck({
      success: false,
      error: {
        code: error.code || 'ROOM_JOIN_FAILED',
        message: error.message || 'Unable to join project room.',
      },
    });
  }
};

/**
 * Handle a client leaving a project-specific room when switching projects or unmounting.
 *
 * @param {import('socket.io').Socket} socket - Authenticated client socket.
 * @param {object} payload - Event payload containing { projectId }.
 * @param {Function} [ack] - Optional acknowledgement callback.
 */
const handleLeaveProjectRoom = async (socket, payload, ack) => {
  const sendAck = typeof ack === 'function' ? ack : () => {};
  const projectId = payload?.projectId;

  if (projectId && mongoose.Types.ObjectId.isValid(projectId)) {
    await socket.leave(getProjectRoomName(projectId));
  }

  sendAck({ success: true });
};

/**
 * Initialize Socket.IO on the shared Express HTTP server.
 *
 * @param {import('http').Server} httpServer - Node HTTP server created in server.js.
 * @returns {import('socket.io').Server} Configured Socket.IO server instance.
 */
const initSocketServer = (httpServer) => {
  io = new Server(httpServer, {
    cors: {
      origin: env.corsOrigins,
      methods: ['GET', 'POST'],
      credentials: true,
    },
  });

  io.use(verifySocketAuth);

  io.on('connection', (socket) => {
    const user = socket.data.user;
    logger.info('Socket.IO client connected', {
      socketId: socket.id,
      userId: user._id.toString(),
      role: user.role,
    });

    // Confirm authenticated connection immediately to the client.
    socket.emit('agent:connected', {
      userId: user._id.toString(),
      role: user.role,
      connectedAt: new Date().toISOString(),
    });

    socket.on('project:join', (payload, ack) => {
      void handleJoinProjectRoom(socket, payload, ack);
    });

    socket.on('project:leave', (payload, ack) => {
      void handleLeaveProjectRoom(socket, payload, ack);
    });

    socket.on('disconnect', (reason) => {
      logger.info('Socket.IO client disconnected', {
        socketId: socket.id,
        reason,
      });
    });
  });

  return io;
};

/**
 * Emit a sanitized agent lifecycle event ONLY to clients authorized in that project's room.
 * Safe no-op if Socket.IO has not been initialized (e.g., unit tests).
 *
 * @param {string|import('mongoose').Types.ObjectId|null} projectId - Target project ID.
 * @param {string} eventName - One of our standard agent:* event names.
 * @param {object} payload - Non-sensitive status, runId, agentName, and timing metadata.
 */
const emitProjectAgentEvent = (projectId, eventName, payload) => {
  if (!io || !projectId) {
    return;
  }

  const roomName = getProjectRoomName(projectId);
  io.to(roomName).emit(eventName, {
    ...payload,
    projectId: String(projectId),
    timestamp: new Date().toISOString(),
  });
};

/**
 * Build and emit a standardized, non-sensitive Socket.IO payload from an AgentRun document.
 * Why: Keeps event payloads uniform across Orchestrator and Requirement Agent without
 * broadcasting raw user prompts or private credentials.
 *
 * @param {object} runRecord - Mongoose AgentRun document or plain run object.
 * @param {string} eventName - Event name (e.g., "agent:run:started", "agent:completed").
 * @param {string} stage - Current backend execution stage label.
 * @param {string} message - Human-readable status summary.
 */
const emitRunLifecycleEvent = (runRecord, eventName, stage, message) => {
  if (!runRecord || !runRecord.project) {
    return;
  }

  emitProjectAgentEvent(runRecord.project, eventName, {
    runId: String(runRecord._id),
    agentName: runRecord.agentName,
    status: runRecord.status,
    stage,
    message,
    modelUsed: runRecord.modelUsed || null,
    startedAt: runRecord.startedAt || null,
    completedAt: runRecord.completedAt || null,
    cancelledAt: runRecord.cancelledAt || null,
    durationMs: runRecord.durationMs ?? null,
    tokenUsage: runRecord.tokenUsage || null,
    errorMessage: runRecord.errorMessage || null,
  });
};

/**
 * Gracefully close all Socket.IO connections during server shutdown.
 *
 * @returns {Promise<void>}
 */
const closeSocketServer = async () => {
  if (!io) return;

  await new Promise((resolve) => {
    io.close(() => resolve());
  });
  io = null;
  logger.info('Socket.IO server closed gracefully.');
};

module.exports = {
  getProjectRoomName,
  initSocketServer,
  emitProjectAgentEvent,
  emitRunLifecycleEvent,
  closeSocketServer,
};
