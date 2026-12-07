/**
 * Authentication Service
 * Contains the core business logic for registering users, hashing passwords with bcrypt,
 * verifying login credentials, and signing/verifying JWT access tokens.
 */
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { AgentRun, User } = require('../models');
const AppError = require('../utils/AppError');

// Cost factor 12 balances strong brute-force protection with fast (~150-250ms) login responses.
const BCRYPT_SALT_ROUNDS = 12;

/**
 * Ensure JWT_SECRET is properly configured before signing or verifying any token.
 */
const assertJwtConfigured = () => {
  if (!env.jwtSecret || env.jwtSecret.length < 16) {
    throw new AppError(
      'Authentication is not configured on the server. Set JWT_SECRET in backend/.env.',
      503,
      'AUTH_NOT_CONFIGURED'
    );
  }
};

/**
 * Sign a JWT token carrying only non-sensitive identity claims (user ID and role).
 * Never put passwords or private secrets inside a JWT payload because payloads are base64-readable.
 */
const signAccessToken = (user) => {
  assertJwtConfigured();
  return jwt.sign(
    {
      sub: user._id.toString(),
      role: user.role,
    },
    env.jwtSecret,
    {
      expiresIn: env.jwtExpiresIn,
    }
  );
};

/**
 * Verify a JWT signature and expiration, mapping library errors into clean HTTP 401 responses.
 */
const verifyAccessToken = (token) => {
  assertJwtConfigured();
  try {
    return jwt.verify(token, env.jwtSecret);
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      throw new AppError(
        'Your session has expired. Please sign in again.',
        401,
        'TOKEN_EXPIRED'
      );
    }
    throw new AppError(
      'Invalid or malformed authentication token.',
      401,
      'INVALID_TOKEN'
    );
  }
};

/**
 * Register a new developer account.
 * Security: Role is hardcoded to "developer" regardless of any extra fields sent by clients.
 */
const registerUser = async ({ name, email, password }) => {
  const existingUser = await User.findOne({ email });
  if (existingUser) {
    throw new AppError(
      'An account with this email already exists.',
      409,
      'EMAIL_ALREADY_EXISTS'
    );
  }

  // Generate a salted one-way hash; the plaintext password is discarded immediately after.
  const passwordHash = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);

  const user = await User.create({
    name,
    email,
    passwordHash,
    role: 'developer',
    lastLoginAt: new Date(),
  });

  const token = signAccessToken(user);

  return {
    user: user.toJSON(),
    token,
  };
};

/**
 * Authenticate an existing user by email and plaintext password.
 */
const loginUser = async ({ email, password }) => {
  // Explicitly request +passwordHash because User.model.js hides it with select: false by default.
  const user = await User.findOne({ email }).select('+passwordHash');

  // Use one generic error message for both missing emails and wrong passwords
  // so attackers cannot enumerate which emails are registered.
  if (!user || !(await user.comparePassword(password))) {
    throw new AppError(
      'Invalid email or password.',
      401,
      'INVALID_CREDENTIALS'
    );
  }

  if (!user.isActive) {
    throw new AppError(
      'This account has been deactivated. Contact an administrator.',
      403,
      'ACCOUNT_DISABLED'
    );
  }

  user.lastLoginAt = new Date();
  await user.save();

  const token = signAccessToken(user);

  return {
    user: user.toJSON(),
    token,
  };
};

/**
 * Update display name and/or AI generation preferences for the authenticated user.
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.user - Authenticated User document.
 * @param {object} params.updates - Validated profile and aiPreferences fields.
 * @returns {Promise<object>} Updated sanitized User JSON.
 */
const updateUserProfile = async ({ user, updates }) => {
  if (updates.name !== undefined) {
    user.name = updates.name;
  }

  if (updates.aiPreferences !== undefined) {
    const current = user.aiPreferences || {};
    user.aiPreferences = {
      preferredModel:
        updates.aiPreferences.preferredModel || current.preferredModel || 'gemini-2.5-flash',
      temperature:
        updates.aiPreferences.temperature !== undefined
          ? updates.aiPreferences.temperature
          : current.temperature ?? 0.25,
      responseStyle:
        updates.aiPreferences.responseStyle || current.responseStyle || 'balanced',
    };
  }

  await user.save();
  return user.toJSON();
};

/**
 * Verify current password via bcrypt and securely hash a new password for the signed-in user.
 * Issues a fresh JWT token so the session remains valid cleanly.
 *
 * @param {object} params
 * @param {import('mongoose').Types.ObjectId|string} params.userId - Authenticated User ID.
 * @param {string} params.currentPassword - Existing plaintext password for verification.
 * @param {string} params.newPassword - Validated new plaintext password.
 * @returns {Promise<{ user: object, token: string }>}
 */
const changeUserPassword = async ({ userId, currentPassword, newPassword }) => {
  const user = await User.findById(userId).select('+passwordHash');
  if (!user) {
    throw new AppError('User account not found.', 404, 'USER_NOT_FOUND');
  }

  const matches = await user.comparePassword(currentPassword);
  if (!matches) {
    throw new AppError(
      'Current password is incorrect.',
      401,
      'INVALID_CURRENT_PASSWORD'
    );
  }

  user.passwordHash = await bcrypt.hash(newPassword, BCRYPT_SALT_ROUNDS);
  await user.save();

  const token = signAccessToken(user);
  return {
    user: user.toJSON(),
    token,
  };
};

/**
 * Aggregate genuine AI agent run and token usage statistics from MongoDB AgentRun history
 * for the authenticated user. Never returns simulated or hardcoded token metrics.
 *
 * @param {import('mongoose').Types.ObjectId|string} userId - Authenticated User ID.
 * @returns {Promise<object>} Aggregated AI telemetry totals and per-agent breakdown.
 */
const getUserAiUsageStats = async (userId) => {
  const runs = await AgentRun.find({ triggeredBy: userId }).select(
    'agentName status modelUsed tokenUsage durationMs createdAt'
  );

  let completedRuns = 0;
  let failedRuns = 0;
  let cancelledRuns = 0;
  let totalPromptTokens = 0;
  let totalCandidatesTokens = 0;
  let totalTokens = 0;
  const byAgent = {};

  for (const run of runs) {
    if (run.status === 'completed') completedRuns += 1;
    if (run.status === 'failed') failedRuns += 1;
    if (run.status === 'cancelled') cancelledRuns += 1;

    const pTokens = run.tokenUsage?.promptTokens || 0;
    const cTokens = run.tokenUsage?.candidatesTokens || 0;
    const sumTokens = run.tokenUsage?.totalTokens || pTokens + cTokens;

    totalPromptTokens += pTokens;
    totalCandidatesTokens += cTokens;
    totalTokens += sumTokens;

    if (!byAgent[run.agentName]) {
      byAgent[run.agentName] = { runs: 0, completed: 0, tokens: 0 };
    }
    byAgent[run.agentName].runs += 1;
    if (run.status === 'completed') {
      byAgent[run.agentName].completed += 1;
    }
    byAgent[run.agentName].tokens += sumTokens;
  }

  return {
    supportedModels: User.SUPPORTED_GEMINI_MODELS,
    totalRuns: runs.length,
    completedRuns,
    failedRuns,
    cancelledRuns,
    totalPromptTokens,
    totalCandidatesTokens,
    totalTokens,
    byAgent,
  };
};

module.exports = {
  signAccessToken,
  verifyAccessToken,
  registerUser,
  loginUser,
  updateUserProfile,
  changeUserPassword,
  getUserAiUsageStats,
};
