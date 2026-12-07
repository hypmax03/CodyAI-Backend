const AppError = require('../utils/AppError');

/**
 * 404 Not Found Middleware
 * Runs only if no route earlier in app.js matched the incoming URL.
 * Creates an operational 404 AppError and passes it to next(err) so errorHandler
 * formats it into our standard JSON error response.
 *
 * @param {import('express').Request} req - Incoming HTTP request.
 * @param {import('express').Response} _res - Unused HTTP response.
 * @param {import('express').NextFunction} next - Express callback that forwards the error.
 */
const notFoundHandler = (req, _res, next) => {
  next(
    new AppError(
      `Route not found: ${req.method} ${req.originalUrl}`,
      404,
      'ROUTE_NOT_FOUND'
    )
  );
};

module.exports = notFoundHandler;
