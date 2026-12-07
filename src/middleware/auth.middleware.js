/**
 * Authentication & Role Authorization Middleware
 * Protects private API endpoints by verifying the user's JWT from an HttpOnly cookie
 * (or Bearer Authorization header for API clients) and attaching req.user.
 */
const { User } = require('../models');
const authService = require('../services/auth.service');
const { AUTH_COOKIE_NAME, parseCookies } = require('../utils/cookies');
const AppError = require('../utils/AppError');

/**
 * Extract the JWT from the HttpOnly cookie first, or fall back to an Authorization: Bearer header.
 */
const extractTokenFromRequest = (req) => {
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[AUTH_COOKIE_NAME]) {
    return cookies[AUTH_COOKIE_NAME];
  }

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }

  return null;
};

/**
 * Verify a raw JWT string and load its active User document from MongoDB.
 * Shared by both Express HTTP authentication and Socket.IO handshake authentication
 * so user validation rules are defined in one place.
 *
 * @param {string} token - Raw JWT token string.
 * @returns {Promise<import('mongoose').Document>} Active Mongoose User document.
 */
const verifyUserFromToken = async (token) => {
  if (!token) {
    throw new AppError(
      'Authentication required. Please sign in to continue.',
      401,
      'AUTHENTICATION_REQUIRED'
    );
  }

  const payload = authService.verifyAccessToken(token);

  // Fetch the current user from MongoDB to confirm the account still exists and is active.
  const user = await User.findById(payload.sub);
  if (!user) {
    throw new AppError(
      'The account belonging to this session no longer exists.',
      401,
      'USER_NOT_FOUND'
    );
  }

  if (!user.isActive) {
    throw new AppError('This account is inactive.', 403, 'ACCOUNT_DISABLED');
  }

  return user;
};

/**
 * Middleware: Require a valid logged-in user.
 * If valid, attaches the sanitized Mongoose User document to req.user and calls next().
 * If missing, expired, or invalid, forwards a 401 AppError to errorHandler.
 */
const authenticate = async (req, _res, next) => {
  try {
    const token = extractTokenFromRequest(req);
    req.user = await verifyUserFromToken(token);
    return next();
  } catch (error) {
    return next(error);
  }
};

/**
 * Middleware Factory: Restrict route access to specific user roles (e.g., authorizeRoles('admin')).
 * Must always run AFTER authenticate so req.user is guaranteed to exist.
 */
const authorizeRoles = (...allowedRoles) => (req, _res, next) => {
  if (!req.user) {
    return next(
      new AppError(
        'Authentication required before role authorization.',
        401,
        'AUTHENTICATION_REQUIRED'
      )
    );
  }

  if (!allowedRoles.includes(req.user.role)) {
    return next(
      new AppError(
        'You do not have permission to access this resource.',
        403,
        'FORBIDDEN'
      )
    );
  }

  return next();
};

module.exports = {
  verifyUserFromToken,
  authenticate,
  authorizeRoles,
};
