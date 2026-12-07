/**
 * Rate Limiting Middleware
 * Protects sensitive authentication routes (/login and /register) from brute-force
 * password guessing and automated spam by limiting requests per client IP address.
 */
const AppError = require('../utils/AppError');
const env = require('../config/env');

/**
 * Create an Express rate-limiter middleware using an in-memory request counter per IP.
 * Why an in-memory Map? For a single-server Node.js app, a Map is simple, transparent,
 * and avoids extra packages (in multi-server production, this can be swapped for Redis).
 *
 * @param {object} options - Limiter configuration.
 * @param {number} options.windowMs - Time window in milliseconds (e.g., 15 minutes).
 * @param {number} options.maxRequests - Maximum allowed requests per IP inside windowMs.
 * @param {string} [options.message] - Error message returned when limit is exceeded.
 * @returns {import('express').RequestHandler} Express middleware function.
 */
const createRateLimiter = ({
  windowMs,
  maxRequests,
  message = 'Too many requests. Please wait a moment and try again.',
}) => {
  // Maps IP address -> { count: number, resetAt: number }
  const requestCounts = new Map();

  /**
   * Check and increment the caller's request count for the current time window.
   */
  const rateLimitMiddleware = (req, res, next) => {
    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    const existing = requestCounts.get(clientIp);

    // Start a fresh window if this IP has not been seen yet or its old window expired.
    if (!existing || now >= existing.resetAt) {
      const resetAt = now + windowMs;
      requestCounts.set(clientIp, { count: 1, resetAt });

      res.setHeader('X-RateLimit-Limit', String(maxRequests));
      res.setHeader('X-RateLimit-Remaining', String(Math.max(0, maxRequests - 1)));
      return next();
    }

    existing.count += 1;
    const remaining = Math.max(0, maxRequests - existing.count);
    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    // Reject requests that exceed the maximum allowed count for this window.
    if (existing.count > maxRequests) {
      const retryAfterSeconds = Math.ceil((existing.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfterSeconds));

      return next(new AppError(message, 429, 'RATE_LIMIT_EXCEEDED'));
    }

    return next();
  };

  return rateLimitMiddleware;
};

// Standard limiter for login and registration: 25 attempts per 15 minutes per IP.
const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 25,
  message: 'Too many authentication attempts. Please wait 15 minutes and try again.',
});

// Limiter for expensive Gemini AI endpoints (stricter in production, generous in local dev/testing).
const aiRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: env.isProduction ? 30 : 120,
  message: 'AI analysis rate limit reached. Please wait a few minutes and try again.',
});

module.exports = {
  createRateLimiter,
  authRateLimiter,
  aiRateLimiter,
};
