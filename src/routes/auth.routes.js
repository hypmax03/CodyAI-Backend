/**
 * Authentication Routes (/api/auth)
 * Public endpoints validate payloads with Zod and enforce rate limiting;
 * /me requires a valid JWT session via authenticate middleware.
 */
const express = require('express');
const {
  register,
  login,
  logout,
  getMe,
  updateMe,
  changePassword,
  getUsage,
} = require('../controllers/auth.controller');
const { validateRequest } = require('../middleware/validate');
const { authenticate } = require('../middleware/auth.middleware');
const { authRateLimiter } = require('../middleware/rateLimit.middleware');
const {
  registerSchema,
  loginSchema,
  updateProfileSchema,
  changePasswordSchema,
} = require('../validators/auth.validator');

const router = express.Router();

router.post('/register', authRateLimiter, validateRequest(registerSchema), register);
router.post('/login', authRateLimiter, validateRequest(loginSchema), login);
router.post('/logout', logout);
router.get('/me', authenticate, getMe);
router.patch('/me', authenticate, validateRequest(updateProfileSchema), updateMe);
router.put(
  '/password',
  authenticate,
  authRateLimiter,
  validateRequest(changePasswordSchema),
  changePassword
);
router.get('/usage', authenticate, getUsage);

module.exports = router;
