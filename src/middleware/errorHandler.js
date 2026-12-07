const { ZodError } = require('zod');
const mongoose = require('mongoose');
const env = require('../config/env');
const logger = require('../utils/logger');
const { formatZodIssues } = require('./validate');

/**
 * Centralized Express Error Handling Middleware
 * Express recognizes an error handler because it accepts 4 parameters: (err, req, res, next).
 * Any error passed to next(err) lands here and is converted into a consistent JSON response.
 */
const errorHandler = (err, req, res, _next) => {
  let statusCode = err.statusCode || 500;
  let code = err.code || 'INTERNAL_SERVER_ERROR';
  let message = err.message || 'An unexpected error occurred.';
  let details = err.details;

  // Normalize Zod request validation errors into HTTP 400 with field-level details.
  if (err instanceof ZodError) {
    statusCode = 400;
    code = 'VALIDATION_ERROR';
    message = 'Request validation failed.';
    details = formatZodIssues(err);
  // Normalize Mongoose schema validation failures into HTTP 400.
  } else if (err instanceof mongoose.Error.ValidationError) {
    statusCode = 400;
    code = 'DATABASE_VALIDATION_ERROR';
    message = 'Database validation failed.';
    details = Object.values(err.errors).map((fieldError) => ({
      path: fieldError.path,
      message: fieldError.message,
    }));
  // Normalize malformed MongoDB ObjectIds into HTTP 400 instead of crashing with 500.
  } else if (err instanceof mongoose.Error.CastError) {
    statusCode = 400;
    code = 'INVALID_IDENTIFIER';
    message = `Invalid value for field "${err.path}".`;
  // Handle MongoDB unique index race conditions (e.g., concurrent duplicate email signups).
  } else if (err && err.code === 11000) {
    statusCode = 409;
    code = 'DUPLICATE_RESOURCE';
    message = 'A record with that unique value already exists.';
  // Convert rejected browser CORS origins into HTTP 403 Forbidden.
  } else if (err.message && err.message.startsWith('CORS:')) {
    statusCode = 403;
    code = 'CORS_ORIGIN_FORBIDDEN';
  }

  // Only log stack traces for unexpected 5xx server errors; omit stacks in production responses.
  if (statusCode >= 500) {
    logger.error('Unhandled server error', {
      method: req.method,
      path: req.originalUrl,
      code,
      message,
      ...(env.isProduction ? {} : { stack: err.stack }),
    });
  }

  res.status(statusCode).json({
    success: false,
    error: {
      code,
      message,
      ...(details ? { details } : {}),
    },
    ...(!env.isProduction && statusCode >= 500 ? { stack: err.stack } : {}),
  });
};

module.exports = errorHandler;
