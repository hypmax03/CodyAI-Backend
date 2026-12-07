/**
 * QA Agents & Sandbox Controller
 * Handles Reviewer, Debugger, Testing Generation, Sandbox Probe, and Confirmed
 * Docker Sandbox Test Execution endpoints under /api/agents.
 */
const orchestrator = require('../services/ai/orchestrator');
const qaWorkflowService = require('../services/qa/qaWorkflow.service');
const dockerSandbox = require('../services/qa/dockerSandbox.service');
const { emitProjectAgentEvent } = require('../services/socket/socket.service');

/**
 * POST /api/agents/orchestrator/project/:id/review
 * Run the Reviewer Agent on generated files for an authorized project.
 */
const startCodeReview = async (req, res, next) => {
  try {
    const result = await orchestrator.startReviewRun({
      project: req.project,
      user: req.user,
      taskId: req.body.taskId,
      filePaths: req.body.filePaths,
      instructions: req.body.instructions,
    });

    res.status(200).json({
      success: true,
      message: 'Code review audit completed successfully.',
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/agents/reviews/project/:id
 * Return latest review audit and full review history for a project.
 */
const getProjectReviews = async (req, res, next) => {
  try {
    const reviews = await qaWorkflowService.getProjectReviewHistory(req.project._id);

    res.status(200).json({
      success: true,
      data: reviews,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/agents/orchestrator/project/:id/debug
 * Run the Debugger Agent to diagnose real errors/failures and propose code fixes.
 */
const startDebugging = async (req, res, next) => {
  try {
    const result = await orchestrator.startDebuggingRun({
      project: req.project,
      user: req.user,
      errorMessage: req.body.errorMessage,
      stackTrace: req.body.stackTrace,
      filePaths: req.body.filePaths,
      reviewId: req.body.reviewId,
      testResultId: req.body.testResultId,
      instructions: req.body.instructions,
    });

    res.status(200).json({
      success: true,
      message: 'Debugger Agent proposed fixes. Review diffs before applying.',
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/agents/debug/project/:id/history
 * List recent Debugger Agent runs and diagnoses for an authorized project.
 */
const getDebugHistory = async (req, res, next) => {
  try {
    const runs = await qaWorkflowService.getProjectDebugHistory(req.project._id);

    res.status(200).json({
      success: true,
      data: {
        count: runs.length,
        runs,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/agents/debug/project/:id/apply-fix
 * Save user-approved Debugger proposed file fixes as new GeneratedFile versions.
 */
const applyDebuggerFix = async (req, res, next) => {
  try {
    const savedFiles = await qaWorkflowService.applyApprovedDebuggerFixes({
      project: req.project,
      user: req.user,
      agentRunId: req.body.agentRunId,
      files: req.body.files,
    });

    res.status(200).json({
      success: true,
      message: `Applied ${savedFiles.length} approved Debugger fix(es) as new version(s).`,
      data: { files: savedFiles },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/agents/testing/sandbox-status
 * Report whether the isolated Docker sandbox runtime is available on the host.
 */
const getSandboxStatus = async (_req, res, next) => {
  try {
    const sandbox = await dockerSandbox.checkDockerSandboxAvailability();

    res.status(200).json({
      success: true,
      data: { sandbox },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/agents/orchestrator/project/:id/tests/generate
 * Generate test suites via the Testing Agent without executing them automatically.
 */
const generateTestSuite = async (req, res, next) => {
  try {
    const result = await orchestrator.startTestGenerationRun({
      project: req.project,
      user: req.user,
      taskId: req.body.taskId,
      filePaths: req.body.filePaths,
      instructions: req.body.instructions,
    });

    res.status(200).json({
      success: true,
      message: 'Test suite generated (awaiting explicit approval for Docker sandbox execution).',
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/agents/testing/project/:id/execute
 * Execute an approved TestResult suite inside the isolated Docker sandbox.
 */
const executeTestSuite = async (req, res, next) => {
  const projectId = req.project._id.toString();

  emitProjectAgentEvent(projectId, 'agent:progress', {
    runId: req.body.testResultId,
    agentName: 'testing',
    status: 'running',
    stage: 'sandbox_executing',
    message: 'Verifying isolated Docker sandbox and running approved test suite.',
  });

  try {
    const outcome = await qaWorkflowService.executeApprovedTestsInSandbox({
      project: req.project,
      user: req.user,
      testResultId: req.body.testResultId,
    });

    emitProjectAgentEvent(projectId, 'agent:completed', {
      runId: req.body.testResultId,
      agentName: 'testing',
      status: 'completed',
      stage: 'sandbox_completed',
      message: `Sandbox test run finished: ${outcome.testResult.summary.passedCount} passed, ${outcome.testResult.summary.failedCount} failed.`,
    });

    res.status(200).json({
      success: true,
      message: 'Docker sandbox test execution completed.',
      data: outcome,
    });
  } catch (error) {
    emitProjectAgentEvent(projectId, 'agent:failed', {
      runId: req.body.testResultId,
      agentName: 'testing',
      status: 'failed',
      stage: 'sandbox_blocked',
      message: error.message || 'Sandbox test execution failed.',
      errorMessage: error.message,
    });
    next(error);
  }
};

/**
 * GET /api/agents/testing/project/:id/results
 * Retrieve latest TestResult and execution history for an authorized project.
 */
const getProjectTestResults = async (req, res, next) => {
  try {
    const results = await qaWorkflowService.getProjectTestResults(req.project._id);

    res.status(200).json({
      success: true,
      data: results,
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  startCodeReview,
  getProjectReviews,
  startDebugging,
  getDebugHistory,
  applyDebuggerFix,
  getSandboxStatus,
  generateTestSuite,
  executeTestSuite,
  getProjectTestResults,
};
