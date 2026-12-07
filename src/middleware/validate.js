const AppError = require('../utils/AppError');

/**
 * Convert a ZodError into a simple array of { path, message } objects for API responses.
 * Shared with errorHandler.js so Zod formatting is defined in one place.
 *
 * @param {import('zod').ZodError} zodError - Validation error returned by Zod.
 * @returns {Array<{ path: string, message: string }>} Readable field errors.
 */
const formatZodIssues = (zodError) =>
  zodError.errors.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));

/**
 * Express Middleware Factory: Validates req.body, req.query, or req.params against a Zod schema.
 * If validation fails, stops the request immediately with HTTP 400 and field-level messages.
 * If validation passes, replaces req[target] with the cleaned/parsed Zod data.
 *
 * @param {import('zod').ZodSchema} schema - Zod schema to validate against.
 * @param {'body'|'query'|'params'} [target='body'] - Which part of the request to validate.
 * @returns {import('express').RequestHandler} Express middleware function.
 */
const validateRequest = (schema, target = 'body') => (req, _res, next) => {
  const result = schema.safeParse(req[target]);

  if (!result.success) {
    const details = formatZodIssues(result.error);
    return next(
      new AppError('Request validation failed.', 400, 'VALIDATION_ERROR', details)
    );
  }

  req[target] = result.data;
  return next();
};

module.exports = {
  formatZodIssues,
  validateRequest,
};
