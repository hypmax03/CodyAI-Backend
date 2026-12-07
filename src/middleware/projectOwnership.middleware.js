/**
 * Project Ownership Authorization Middleware
 * Fetches the requested project by req.params.id and verifies that either:
 * 1. The logged-in user owns the project (project.owner === req.user._id), OR
 * 2. The logged-in user has the "admin" role.
 * Why: Prevents one developer from viewing, editing, or deleting another developer's project.
 */
const { Project } = require('../models');
const AppError = require('../utils/AppError');

/**
 * Load a Project by ID and enforce owner-or-admin access before running the controller.
 * Attaches the authorized document to req.project so controllers do not re-query MongoDB.
 *
 * @param {import('express').Request} req - Express request (expects req.params.id and req.user).
 * @param {import('express').Response} _res - Unused Express response.
 * @param {import('express').NextFunction} next - Express callback.
 */
const loadOwnedProject = async (req, _res, next) => {
  try {
    const project = await Project.findById(req.params.id).populate(
      'owner',
      'name email role'
    );

    if (!project) {
      return next(
        new AppError('Project not found.', 404, 'PROJECT_NOT_FOUND')
      );
    }

    const ownerId = project.owner?._id
      ? project.owner._id.toString()
      : String(project.owner);
    const isOwner = ownerId === req.user._id.toString();
    const isAdmin = req.user.role === 'admin';

    if (!isOwner && !isAdmin) {
      return next(
        new AppError(
          'You do not have permission to access this project.',
          403,
          'FORBIDDEN'
        )
      );
    }

    req.project = project;
    return next();
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  loadOwnedProject,
};
