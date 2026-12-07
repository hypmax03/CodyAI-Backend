/**
 * Application Logger Utility
 * Provides timestamped console logging and protects secrets by redacting database
 * passwords before any connection string is printed.
 */

/**
 * Return the current UTC timestamp in ISO format (e.g., "2026-12-07T07:20:00.000Z").
 * @returns {string} Formatted timestamp string.
 */
const formatTimestamp = () => new Date().toISOString();

/**
 * Mask username and password credentials inside a MongoDB URI before logging.
 * Why: Prevents accidentally leaking database passwords into terminal logs or log files.
 *
 * @param {string} [value=''] - Raw MongoDB connection string.
 * @returns {string} Connection string with credentials replaced by "***:***".
 */
const redactUriCredentials = (value = '') =>
  String(value).replace(/(mongodb(?:\+srv)?:\/\/)([^:@/]+):([^@/]+)@/gi, '$1***:***@');

/**
 * Shared internal helper that formats and prints a single log line.
 * Why: Avoids duplicating the same timestamp and metadata check across info/warn/error.
 *
 * @param {'INFO'|'WARN'|'ERROR'} level - Log severity label.
 * @param {'log'|'warn'|'error'} consoleMethod - Console output method to call.
 * @param {string} message - Human-readable log message.
 * @param {unknown} [meta] - Optional structured context object.
 */
const writeLog = (level, consoleMethod, message, meta) => {
  const prefix = `[${formatTimestamp()}] [${level}] ${message}`;

  if (meta !== undefined) {
    console[consoleMethod](prefix, meta);
    return;
  }

  console[consoleMethod](prefix);
};

const logger = {
  /**
   * Log normal informational events (startup, DB connected, shutdown steps).
   * @param {string} message
   * @param {unknown} [meta]
   */
  info(message, meta) {
    writeLog('INFO', 'log', message, meta);
  },

  /**
   * Log non-fatal warnings (missing optional env vars, retries, disconnects).
   * @param {string} message
   * @param {unknown} [meta]
   */
  warn(message, meta) {
    writeLog('WARN', 'warn', message, meta);
  },

  /**
   * Log failures and unexpected runtime errors.
   * @param {string} message
   * @param {unknown} [meta]
   */
  error(message, meta) {
    writeLog('ERROR', 'error', message, meta);
  },

  redactUriCredentials,
};

module.exports = logger;
