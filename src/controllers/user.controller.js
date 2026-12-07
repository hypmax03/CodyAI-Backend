/**
 * User Management Controller (Admin-Protected)
 * Demonstrates role-based access control: only users with role === "admin" can list accounts.
 */
const { User } = require('../models');

/**
 * GET /api/users
 * Returns sanitized user profiles (passwordHash is never included).
 */
const listUsers = async (_req, res, next) => {
  try {
    const users = await User.find()
      .sort({ createdAt: -1 })
      .select('name email role plan isActive lastLoginAt createdAt');

    res.status(200).json({
      success: true,
      data: {
        count: users.length,
        users,
      },
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  listUsers,
};
