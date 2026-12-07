/**
 * Project Management Routes (/api/projects)
 * Every route requires a valid JWT session via authenticate.
 * Single-project routes (/:id) also enforce ownership via loadOwnedProject.
 */
const express = require('express');
const {
  createProject,
  listProjects,
  getProjectStats,
  getProjectById,
  updateProject,
  deleteProject,
} = require('../controllers/project.controller');
const { authenticate } = require('../middleware/auth.middleware');
const { validateRequest } = require('../middleware/validate');
const { loadOwnedProject } = require('../middleware/projectOwnership.middleware');
const {
  createProjectSchema,
  updateProjectSchema,
  listProjectsQuerySchema,
  projectIdParamSchema,
} = require('../validators/project.validator');

const router = express.Router();

// Protect all /api/projects endpoints behind JWT authentication.
router.use(authenticate);

// Important: Place /stats BEFORE /:id so Express does not treat "stats" as a project ID.
router.get('/stats', getProjectStats);
router.get('/', validateRequest(listProjectsQuerySchema, 'query'), listProjects);
router.post('/', validateRequest(createProjectSchema), createProject);

router.get(
  '/:id',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  getProjectById
);
router.put(
  '/:id',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  validateRequest(updateProjectSchema),
  updateProject
);
router.delete(
  '/:id',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  deleteProject
);

module.exports = router;
