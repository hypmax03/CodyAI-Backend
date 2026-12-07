/**
 * Authentication Controller
 * Connects HTTP routes (/api/auth/*) to authService and manages the HttpOnly session cookie.
 * Notice controllers stay thin: validation happens in middleware, business logic in services.
 */
const authService = require('../services/auth.service');
const { setAuthCookie, clearAuthCookie } = require('../utils/cookies');

/**
 * POST /api/auth/register
 * Creates a new "developer" user, sets an HttpOnly JWT cookie, and returns the sanitized user profile.
 */
const register = async (req, res, next) => {
  try {
    const { name, email, password } = req.body;
    const { user, token } = await authService.registerUser({ name, email, password });

    setAuthCookie(res, token);

    res.status(201).json({
      success: true,
      message: 'Account registered successfully.',
      data: { user },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/auth/login
 * Verifies user credentials, updates lastLoginAt, sets an HttpOnly JWT cookie, and returns user info.
 */
const login = async (req, res, next) => {
  try {
    const { email, password } = req.body;
    const { user, token } = await authService.loginUser({ email, password });

    setAuthCookie(res, token);

    res.status(200).json({
      success: true,
      message: 'Signed in successfully.',
      data: { user },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/auth/logout
 * Clears the browser's HttpOnly authentication cookie so subsequent requests are unauthenticated.
 */
const logout = (_req, res) => {
  clearAuthCookie(res);

  res.status(200).json({
    success: true,
    message: 'Signed out successfully.',
  });
};

/**
 * GET /api/auth/me
 * Protected route returning the currently authenticated user attached by authenticate middleware.
 */
const getMe = (req, res) => {
  res.status(200).json({
    success: true,
    data: {
      user: req.user.toJSON(),
    },
  });
};

/**
 * PATCH /api/auth/me
 * Update the signed-in user's display name and/or AI generation preferences.
 */
const updateMe = async (req, res, next) => {
  try {
    const user = await authService.updateUserProfile({
      user: req.user,
      updates: req.body,
    });

    res.status(200).json({
      success: true,
      message: 'Account settings saved successfully.',
      data: { user },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PUT /api/auth/password
 * Verify current password, update passwordHash securely, and refresh session cookie.
 */
const changePassword = async (req, res, next) => {
  try {
    const { user, token } = await authService.changeUserPassword({
      userId: req.user._id,
      currentPassword: req.body.currentPassword,
      newPassword: req.body.newPassword,
    });

    setAuthCookie(res, token);

    res.status(200).json({
      success: true,
      message: 'Password updated successfully.',
      data: { user },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/auth/usage
 * Return real AgentRun and Gemini token usage statistics for the signed-in user.
 */
const getUsage = async (req, res, next) => {
  try {
    const usage = await authService.getUserAiUsageStats(req.user._id);

    res.status(200).json({
      success: true,
      data: { usage },
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  register,
  login,
  logout,
  getMe,
  updateMe,
  changePassword,
  getUsage,
};
