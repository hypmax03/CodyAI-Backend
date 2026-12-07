/**
 * Architecture Visualizer Controller
 * Handles HTTP requests for generating/regenerating system architecture via the
 * Architect Agent, retrieving latest & historical versions, comparing versions,
 * approving snapshots, and safely restoring older versions.
 */
const orchestrator = require('../services/ai/orchestrator');
const architectureService = require('../services/architecture/architecture.service');

/**
 * POST /api/agents/orchestrator/project/:id/architecture
 * Trigger the Gemini-powered Architect Agent and save a new draft ArchitectureVersion.
 */
const generateProjectArchitecture = async (req, res, next) => {
  try {
    const result = await orchestrator.startArchitectureRun({
      project: req.project,
      user: req.user,
      architectureNotes: req.body.architectureNotes,
      includeGeneratedFiles: req.body.includeGeneratedFiles,
    });

    res.status(200).json({
      success: true,
      message: `Generated system architecture draft v${result.architectureVersion.version}.`,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/agents/architecture/project/:id
 * Return the project's latest draft/approved architecture, active approved snapshot, and version count.
 */
const getLatestArchitecture = async (req, res, next) => {
  try {
    const summary = await architectureService.getLatestArchitecture(req.project);

    res.status(200).json({
      success: true,
      data: summary,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/agents/architecture/project/:id/history
 * List all saved architecture versions (newest first) for an authorized project.
 */
const listArchitectureHistory = async (req, res, next) => {
  try {
    const versions = await architectureService.listArchitectureHistory(
      req.project._id
    );

    res.status(200).json({
      success: true,
      data: {
        count: versions.length,
        versions,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/agents/architecture/project/:id/version/:version
 * Return one exact historical or current architecture version.
 */
const getArchitectureByVersion = async (req, res, next) => {
  try {
    const architectureVersion = await architectureService.getArchitectureByVersion({
      projectId: req.project._id,
      version: Number(req.params.version),
    });

    res.status(200).json({
      success: true,
      data: { architectureVersion },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/agents/architecture/project/:id/compare?baseVersion=1&targetVersion=2
 * Compare two architecture versions and return structural changes.
 */
const compareArchitectureVersions = async (req, res, next) => {
  try {
    const comparison = await architectureService.compareArchitectureVersions({
      projectId: req.project._id,
      baseVersion: Number(req.query.baseVersion),
      targetVersion: Number(req.query.targetVersion),
    });

    res.status(200).json({
      success: true,
      data: { comparison },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/agents/architecture/project/:id/approve
 * Approve an architecture version after review (blocks silent overwrite of prior approvals).
 */
const approveArchitectureVersion = async (req, res, next) => {
  try {
    const result = await architectureService.approveArchitectureVersion({
      project: req.project,
      user: req.user,
      version: req.body.version,
      confirmReplaceApproved: req.body.confirmReplaceApproved,
    });

    res.status(200).json({
      success: true,
      message: `Architecture v${result.approvedRecord.version} approved and set as active project architecture.`,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/agents/architecture/project/:id/restore
 * Restore a previous architecture version by saving a new draft version (latest + 1).
 */
const restoreArchitectureVersion = async (req, res, next) => {
  try {
    const restoredVersion = await architectureService.restoreArchitectureVersion({
      project: req.project,
      user: req.user,
      targetVersion: req.body.targetVersion,
    });

    res.status(200).json({
      success: true,
      message: `Restored v${req.body.targetVersion} into new draft version v${restoredVersion.version}.`,
      data: { architectureVersion: restoredVersion },
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  generateProjectArchitecture,
  getLatestArchitecture,
  listArchitectureHistory,
  getArchitectureByVersion,
  compareArchitectureVersions,
  approveArchitectureVersion,
  restoreArchitectureVersion,
};
