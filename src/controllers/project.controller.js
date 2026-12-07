/**
 * Project Controller
 * Connects HTTP routes (/api/projects/*) to projectService.
 * Validation and ownership checks happen in middleware before these handlers execute.
 */
const projectService = require('../services/project.service');

/**
 * POST /api/projects
 * Creates a new project owned by the authenticated user (req.user._id).
 */
const createProject = async (req, res, next) => {
  try {
    const project = await projectService.createProject(req.user._id, req.body);

    res.status(201).json({
      success: true,
      message: 'Project created successfully.',
      data: { project },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/projects
 * Lists all projects owned by the authenticated user, supporting search, status, and sort queries.
 */
const listProjects = async (req, res, next) => {
  try {
    const projects = await projectService.listProjects(req.user, req.query);

    res.status(200).json({
      success: true,
      data: {
        count: projects.length,
        projects,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/projects/stats
 * Returns real MongoDB counts and the 5 most recently updated projects for the user's dashboard.
 */
const getProjectStats = async (req, res, next) => {
  try {
    const stats = await projectService.getProjectStats(req.user);

    res.status(200).json({
      success: true,
      data: { stats },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/projects/:id
 * Returns full details for one authorized project loaded by loadOwnedProject middleware.
 */
const getProjectById = (req, res) => {
  res.status(200).json({
    success: true,
    data: { project: req.project },
  });
};

/**
 * PUT /api/projects/:id
 * Updates allowed fields on an authorized project and returns the saved document.
 */
const updateProject = async (req, res, next) => {
  try {
    const project = await projectService.updateProject(req.project, req.body);

    res.status(200).json({
      success: true,
      message: 'Project updated successfully.',
      data: { project },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/projects/:id
 * Permanently removes an authorized project from MongoDB.
 */
const deleteProject = async (req, res, next) => {
  try {
    await projectService.deleteProject(req.project);

    res.status(200).json({
      success: true,
      message: 'Project deleted successfully.',
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  createProject,
  listProjects,
  getProjectStats,
  getProjectById,
  updateProject,
  deleteProject,
};
