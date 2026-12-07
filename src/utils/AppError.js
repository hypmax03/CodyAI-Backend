class AppError extends Error {
  /**
   * Operational error for predictable HTTP error responses.
   * @param {string} message - Human-readable error message.
   * @param {number} statusCode - HTTP status code (e.g., 400, 404, 503).
   * @param {string} code - Machine-readable error code.
   * @param {unknown} [details] - Optional structured validation or context details.
   */
  constructor(message, statusCode = 500, code = 'INTERNAL_ERROR', details = undefined) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

module.exports = AppError;
