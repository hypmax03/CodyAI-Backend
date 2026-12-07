/**
 * AI Agent & Orchestration Routes (/api/agents)
 * All endpoints require JWT authentication.
 * Analysis & planning endpoints enforce AI rate limiting; project routes enforce ownership.
 */
const express = require('express');
const {
  getAiStatus,
  analyzeRequirements,
  getProjectRequirements,
  approveProjectRequirements,
  startPlanningRun,
  getProjectPlan,
  listProjectRuns,
  getRunById,
  cancelRun,
} = require('../controllers/agent.controller');
const {
  generateTaskCode,
  listProjectFiles,
  getGeneratedFileById,
  getFileVersionHistory,
  getSpecificFileVersion,
  saveManualFileEdit,
  applyProposedFiles,
  regenerateFile,
  restoreFileVersion,
} = require('../controllers/code.controller');
const {
  generateProjectArchitecture,
  getLatestArchitecture,
  listArchitectureHistory,
  getArchitectureByVersion,
  compareArchitectureVersions,
  approveArchitectureVersion,
  restoreArchitectureVersion,
} = require('../controllers/architecture.controller');
const {
  startCodeReview,
  getProjectReviews,
  startDebugging,
  getDebugHistory,
  applyDebuggerFix,
  getSandboxStatus,
  generateTestSuite,
  executeTestSuite,
  getProjectTestResults,
} = require('../controllers/qa.controller');
const { authenticate } = require('../middleware/auth.middleware');
const { aiRateLimiter } = require('../middleware/rateLimit.middleware');
const { validateRequest } = require('../middleware/validate');
const { loadOwnedProject } = require('../middleware/projectOwnership.middleware');
const { projectIdParamSchema } = require('../validators/project.validator');
const {
  analyzeRequirementInputSchema,
  approveRequirementSchema,
} = require('../validators/requirement.validator');
const {
  runIdParamSchema,
  startPlanRunSchema,
} = require('../validators/planner.validator');
const {
  fileIdParamSchema,
  fileVersionParamSchema,
  filePathQuerySchema,
  generateTaskCodeSchema,
  saveFileEditSchema,
  approveProposedFilesSchema,
  regenerateFileSchema,
  restoreFileVersionSchema,
} = require('../validators/developer.validator');
const {
  architectureVersionParamSchema,
  generateArchitectureSchema,
  approveArchitectureSchema,
  restoreArchitectureSchema,
  compareArchitectureQuerySchema,
} = require('../validators/architecture.validator');
const {
  startReviewSchema,
  startDebugSchema,
  startTestGenSchema,
  executeSandboxTestsSchema,
} = require('../validators/qaAgents.validator');

const router = express.Router();

// Protect all /api/agents endpoints behind JWT authentication.
router.use(authenticate);

router.get('/status', getAiStatus);

// Requirement Analyzer endpoints (Day 4)
router.post(
  '/requirement/analyze',
  aiRateLimiter,
  validateRequest(analyzeRequirementInputSchema),
  analyzeRequirements
);

router.get(
  '/requirement/project/:id',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  getProjectRequirements
);

router.post(
  '/requirement/project/:id/approve',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  validateRequest(approveRequirementSchema),
  approveProjectRequirements
);

// Orchestrator & Planner Agent endpoints (Day 5)
router.post(
  '/orchestrator/project/:id/plan',
  aiRateLimiter,
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  validateRequest(startPlanRunSchema),
  startPlanningRun
);

router.get(
  '/plan/project/:id',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  getProjectPlan
);

// Important: /runs/project/:id must appear BEFORE /runs/:runId.
router.get(
  '/runs/project/:id',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  listProjectRuns
);

router.get(
  '/runs/:runId',
  validateRequest(runIdParamSchema, 'params'),
  getRunById
);

router.post(
  '/runs/:runId/cancel',
  validateRequest(runIdParamSchema, 'params'),
  cancelRun
);

// Developer Agent & GeneratedFile Code Studio endpoints (Day 7)
router.post(
  '/orchestrator/project/:id/develop',
  aiRateLimiter,
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  validateRequest(generateTaskCodeSchema),
  generateTaskCode
);

router.get(
  '/files/project/:id',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  listProjectFiles
);

router.get(
  '/files/project/:id/versions',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  validateRequest(filePathQuerySchema, 'query'),
  getFileVersionHistory
);

router.get(
  '/files/project/:id/version/:version',
  validateRequest(fileVersionParamSchema, 'params'),
  loadOwnedProject,
  validateRequest(filePathQuerySchema, 'query'),
  getSpecificFileVersion
);

router.put(
  '/files/project/:id/save',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  validateRequest(saveFileEditSchema),
  saveManualFileEdit
);

router.post(
  '/files/project/:id/apply-proposed',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  validateRequest(approveProposedFilesSchema),
  applyProposedFiles
);

router.post(
  '/files/project/:id/regenerate',
  aiRateLimiter,
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  validateRequest(regenerateFileSchema),
  regenerateFile
);

router.post(
  '/files/project/:id/restore',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  validateRequest(restoreFileVersionSchema),
  restoreFileVersion
);

// Important: /files/:fileId must stay AFTER /files/project/:id routes.
router.get(
  '/files/:fileId',
  validateRequest(fileIdParamSchema, 'params'),
  getGeneratedFileById
);

// Architecture Visualizer & Architect Agent endpoints (Day 8)
router.post(
  '/orchestrator/project/:id/architecture',
  aiRateLimiter,
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  validateRequest(generateArchitectureSchema),
  generateProjectArchitecture
);

router.get(
  '/architecture/project/:id',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  getLatestArchitecture
);

router.get(
  '/architecture/project/:id/history',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  listArchitectureHistory
);

router.get(
  '/architecture/project/:id/version/:version',
  validateRequest(architectureVersionParamSchema, 'params'),
  loadOwnedProject,
  getArchitectureByVersion
);

router.get(
  '/architecture/project/:id/compare',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  validateRequest(compareArchitectureQuerySchema, 'query'),
  compareArchitectureVersions
);

router.post(
  '/architecture/project/:id/approve',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  validateRequest(approveArchitectureSchema),
  approveArchitectureVersion
);

router.post(
  '/architecture/project/:id/restore',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  validateRequest(restoreArchitectureSchema),
  restoreArchitectureVersion
);

// Reviewer, Debugger & Testing Agents + Isolated Docker Sandbox (Day 9)
router.post(
  '/orchestrator/project/:id/review',
  aiRateLimiter,
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  validateRequest(startReviewSchema),
  startCodeReview
);

router.get(
  '/reviews/project/:id',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  getProjectReviews
);

router.post(
  '/orchestrator/project/:id/debug',
  aiRateLimiter,
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  validateRequest(startDebugSchema),
  startDebugging
);

router.get(
  '/debug/project/:id/history',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  getDebugHistory
);

router.post(
  '/debug/project/:id/apply-fix',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  validateRequest(approveProposedFilesSchema),
  applyDebuggerFix
);

router.get('/testing/sandbox-status', getSandboxStatus);

router.post(
  '/orchestrator/project/:id/tests/generate',
  aiRateLimiter,
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  validateRequest(startTestGenSchema),
  generateTestSuite
);

router.post(
  '/testing/project/:id/execute',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  validateRequest(executeSandboxTestsSchema),
  executeTestSuite
);

router.get(
  '/testing/project/:id/results',
  validateRequest(projectIdParamSchema, 'params'),
  loadOwnedProject,
  getProjectTestResults
);

module.exports = router;
