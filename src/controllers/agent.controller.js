/**
 * AI Agent Controller
 * Handles HTTP endpoints for checking AI pipeline readiness, running the Requirement Analyzer
 * and Planner Agents via Gemini, managing orchestration runs, and saving plans/specifications.
 */
const geminiService = require('../services/ai/gemini.service');
const orchestrator = require('../services/ai/orchestrator');
const agentService = require('../services/ai/agent.service');

/**
 * GET /api/agents/status
 * Returns non-sensitive Gemini configuration status and the 8-agent blueprint.
 */
const getAiStatus = (_req, res) => {
  res.status(200).json({
    success: true,
    data: {
      ai: geminiService.getGeminiStatus(),
      pipeline: orchestrator.getPipelineBlueprint(),
    },
  });
};

/**
 * POST /api/agents/requirement/analyze
 * Runs the Requirement Analyzer Agent using Gemini and returns a structured 18-section analysis
 * plus the saved AgentRun record for review.
 */
const analyzeRequirements = async (req, res, next) => {
  try {
    const result = await agentService.runRequirementAnalysis({
      user: req.user,
      input: req.body,
    });

    res.status(200).json({
      success: true,
      message: 'Requirement analysis generated successfully.',
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/agents/requirement/project/:id
 * Returns the authorized project (including approved specifications) and its past Requirement Agent runs.
 */
const getProjectRequirements = async (req, res, next) => {
  try {
    const runs = await agentService.getProjectRequirementHistory(req.project);

    res.status(200).json({
      success: true,
      data: {
        project: req.project,
        runs,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/agents/requirement/project/:id/approve
 * Saves the user-reviewed and approved requirement analysis onto Project.specifications.
 */
const approveProjectRequirements = async (req, res, next) => {
  try {
    const updatedProject = await agentService.approveProjectRequirements({
      project: req.project,
      analysis: req.body.analysis,
      runId: req.body.runId,
    });

    res.status(200).json({
      success: true,
      message: 'Project specifications approved and saved.',
      data: {
        project: updatedProject,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/agents/orchestrator/project/:id/plan
 * Starts a Planner Agent orchestration run using the project's approved specifications.
 */
const startPlanningRun = async (req, res, next) => {
  try {
    const result = await orchestrator.startPlanningRun({
      project: req.project,
      user: req.user,
      planningNotes: req.body.planningNotes,
    });

    res.status(200).json({
      success: true,
      message: 'Development plan generated successfully.',
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/agents/plan/project/:id
 * Returns the saved development plan for an authorized project.
 */
const getProjectPlan = (req, res) => {
  const result = orchestrator.getProjectPlan(req.project);

  res.status(200).json({
    success: true,
    data: result,
  });
};

/**
 * GET /api/agents/runs/project/:id
 * Lists orchestration runs for an authorized project (optionally filtered by ?agentName=).
 */
const listProjectRuns = async (req, res, next) => {
  try {
    const runs = await orchestrator.listProjectRuns({
      project: req.project,
      agentName: req.query.agentName,
    });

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
 * GET /api/agents/runs/:runId
 * Returns one specific AgentRun after verifying project ownership or admin role.
 */
const getRunById = async (req, res, next) => {
  try {
    const run = await orchestrator.getRunById({
      runId: req.params.runId,
      user: req.user,
    });

    res.status(200).json({
      success: true,
      data: {
        run: run.toJSON(),
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/agents/runs/:runId/cancel
 * Cancels an eligible pending or running orchestration run.
 */
const cancelRun = async (req, res, next) => {
  try {
    const run = await orchestrator.cancelRun({
      runId: req.params.runId,
      user: req.user,
    });

    res.status(200).json({
      success: true,
      message: 'Orchestration run cancelled.',
      data: { run },
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getAiStatus,
  analyzeRequirements,
  getProjectRequirements,
  approveProjectRequirements,
  startPlanningRun,
  getProjectPlan,
  listProjectRuns,
  getRunById,
  cancelRun,
};
