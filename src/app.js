/**
 * Express Application Setup
 * Configures HTTP security headers, request body limits, CORS protection,
 * REST API routes under /api, and centralized 404 + error handling middleware.
 */
const express = require('express');
const cors = require('cors');
const env = require('./config/env');
const apiRoutes = require('./routes');
const notFoundHandler = require('./middleware/notFound');
const errorHandler = require('./middleware/errorHandler');

const app = express();

// Hide Express server fingerprint header so automated scanners receive less stack info.
app.disable('x-powered-by');

/**
 * Attach defense-in-depth HTTP security headers to every Express response.
 *
 * @param {import('express').Request} _req - Incoming HTTP request.
 * @param {import('express').Response} res - Outgoing HTTP response.
 * @param {import('express').NextFunction} next - Middleware continuation callback.
 */
const applySecurityHeaders = (_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

  if (env.isProduction) {
    res.setHeader(
      'Strict-Transport-Security',
      'max-age=31536000; includeSubDomains'
    );
  }

  return next();
};

app.use(applySecurityHeaders);

// 1. Parse incoming JSON and URL-encoded request bodies into req.body (capped at 1MB to prevent abuse).
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// 2. Configure CORS (Cross-Origin Resource Sharing) so only our configured Next.js frontend
//    origins (e.g., http://localhost:3000) can read API responses from a browser.
app.use(
  cors({
    origin(origin, callback) {
      // Non-browser tools (like curl, PowerShell, or health monitors) send no Origin header.
      if (!origin) {
        return callback(null, true);
      }
      if (env.corsOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error(`CORS: Origin "${origin}" is not allowed.`));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: true,
  })
);

// 3. Mount all versionless REST API routes under the /api prefix (e.g., /api/health).
app.use('/api', apiRoutes);

// 4. Error pipeline (must stay AFTER routes):
//    If no route matched, create a 404 AppError, then format every error uniformly in errorHandler.
app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
