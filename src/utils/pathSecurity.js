/**
 * Workspace Path Security Utilities
 * Normalizes and validates relative file paths for AI-generated and user-edited files.
 * Important: NeuralForge AI stores generated code inside MongoDB (never writing AI output
 * directly to the server filesystem), AND we still strictly enforce safe relative paths
 * so directory traversal, drive prefixes, and sensitive config targets are rejected early.
 */
const AppError = require('./AppError');

const BLOCKED_SEGMENTS = new Set(['.git', 'node_modules', '.next', 'dist', 'build']);
const ALLOWED_SEGMENT_REGEX = /^[A-Za-z0-9._\-\[\]@]+$/;
const MAX_PATH_LENGTH = 240;
const MAX_PATH_SEGMENTS = 12;

/**
 * Check whether a file path targets a restricted environment/secret file.
 * Allows ".env.example" templates while blocking ".env", ".env.local", etc.
 *
 * @param {string} fileName - Final path segment (basename).
 * @returns {boolean} True if the filename is considered unsafe/sensitive.
 */
const isSensitiveConfigFile = (fileName) => {
  const lower = fileName.toLowerCase();
  if (lower === '.env.example') {
    return false;
  }
  return lower === '.env' || lower.startsWith('.env.');
};

/**
 * Validate and normalize a relative project file path.
 * Rejects traversal (".."), leading slashes, Windows drive letters ("C:"), control chars,
 * protocol URLs, empty segments, and disallowed characters.
 *
 * @param {string} rawPath - Candidate file path provided by AI or client input.
 * @returns {{ valid: true, normalizedPath: string, fileName: string } | { valid: false, reason: string }}
 */
const validateWorkspacePath = (rawPath) => {
  if (typeof rawPath !== 'string') {
    return { valid: false, reason: 'File path must be a string.' };
  }

  const trimmed = rawPath.trim();
  if (!trimmed) {
    return { valid: false, reason: 'File path cannot be empty.' };
  }

  if (trimmed.length > MAX_PATH_LENGTH) {
    return {
      valid: false,
      reason: `File path cannot exceed ${MAX_PATH_LENGTH} characters.`,
    };
  }

  // Reject null bytes and non-printable ASCII control characters.
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    return { valid: false, reason: 'File path contains illegal control characters.' };
  }

  // Normalize Windows backslashes to POSIX forward slashes before segment checks.
  const unixPath = trimmed.replace(/\\/g, '/');

  if (unixPath.startsWith('/') || unixPath.startsWith('~')) {
    return { valid: false, reason: 'Absolute or home-directory paths are not allowed.' };
  }

  if (/^[a-zA-Z]:/.test(unixPath)) {
    return { valid: false, reason: 'Drive-letter paths are not allowed.' };
  }

  if (unixPath.includes('://')) {
    return { valid: false, reason: 'URL schemes are not allowed in file paths.' };
  }

  const segments = unixPath.split('/');
  if (segments.length > MAX_PATH_SEGMENTS) {
    return {
      valid: false,
      reason: `File path depth cannot exceed ${MAX_PATH_SEGMENTS} folders.`,
    };
  }

  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      return {
        valid: false,
        reason: 'File path contains empty or directory-traversal segments.',
      };
    }

    if (BLOCKED_SEGMENTS.has(segment.toLowerCase())) {
      return {
        valid: false,
        reason: `Folder "${segment}" is restricted and cannot be targeted.`,
      };
    }

    if (!ALLOWED_SEGMENT_REGEX.test(segment)) {
      return {
        valid: false,
        reason: `Path segment "${segment}" contains unsafe characters.`,
      };
    }
  }

  const fileName = segments[segments.length - 1];
  if (isSensitiveConfigFile(fileName)) {
    return {
      valid: false,
      reason: 'Modifying environment secret files (.env) is not allowed.',
    };
  }

  return {
    valid: true,
    normalizedPath: segments.join('/'),
    fileName,
  };
};

/**
 * Normalize a workspace path or throw an AppError (400 UNSAFE_FILE_PATH) when invalid.
 *
 * @param {string} rawPath - Input path to verify.
 * @returns {{ normalizedPath: string, fileName: string }} Validated path components.
 */
const assertSafeWorkspacePath = (rawPath) => {
  const result = validateWorkspacePath(rawPath);
  if (!result.valid) {
    throw new AppError(result.reason, 400, 'UNSAFE_FILE_PATH');
  }
  return {
    normalizedPath: result.normalizedPath,
    fileName: result.fileName,
  };
};

/**
 * Infer a Monaco-compatible language identifier from a file extension when omitted.
 *
 * @param {string} filePath - Normalized file path.
 * @returns {string} Language identifier (e.g., "typescript", "javascript", "json").
 */
const inferLanguageFromPath = (filePath) => {
  const lower = String(filePath || '').toLowerCase();
  if (lower.endsWith('.tsx')) return 'typescript';
  if (lower.endsWith('.ts')) return 'typescript';
  if (lower.endsWith('.jsx')) return 'javascript';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return 'javascript';
  }
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.css') || lower.endsWith('.scss')) return 'css';
  if (lower.endsWith('.html')) return 'html';
  if (lower.endsWith('.md')) return 'markdown';
  if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml';
  if (lower.endsWith('.sql')) return 'sql';
  if (lower.endsWith('.py')) return 'python';
  return 'plaintext';
};

module.exports = {
  validateWorkspacePath,
  assertSafeWorkspacePath,
  inferLanguageFromPath,
};
