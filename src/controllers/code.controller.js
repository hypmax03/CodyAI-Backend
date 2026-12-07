/**
 * Code Generation & GeneratedFile Controller
 * Handles Developer Agent code generation, file listing, version history inspection,
 * manual Monaco Editor saves, explicit overwrite approval, AI regeneration, and version restoration.
 */
const orchestrator = require('../services/ai/orchestrator');
const generatedFileService = require('../services/code/generatedFile.service');

/**
 * POST /api/agents/orchestrator/project/:id/develop
 * Run the Developer Agent for a selected task in the project's development plan.
 */
const generateTaskCode = async (req, res, next) => {
  try {
    const result = await orchestrator.startDeveloperRun({
      project: req.project,
      user: req.user,
      taskId: req.body.taskId,
      instructions: req.body.instructions,
      relevantFilePaths: req.body.relevantFilePaths,
    });

    res.status(200).json({
      success: true,
      message:
        result.proposedUpdates.length > 0
          ? 'Code generated. Review proposed updates before overwriting existing files.'
          : 'Code generated and saved successfully.',
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/agents/files/project/:id
 * List the latest saved version of every generated file for an authorized project.
 */
const listProjectFiles = async (req, res, next) => {
  try {
    const files = await generatedFileService.listLatestProjectFiles(
      req.project._id
    );

    res.status(200).json({
      success: true,
      data: {
        count: files.length,
        files,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/agents/files/:fileId
 * Fetch one GeneratedFile document by ID after verifying project ownership.
 */
const getGeneratedFileById = async (req, res, next) => {
  try {
    const file = await generatedFileService.getGeneratedFileById({
      fileId: req.params.fileId,
      user: req.user,
    });

    res.status(200).json({
      success: true,
      data: { file },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/agents/files/project/:id/versions?filePath=...
 * Return all saved versions (newest first) for a given relative filePath.
 */
const getFileVersionHistory = async (req, res, next) => {
  try {
    const versions = await generatedFileService.getFileVersionHistory({
      projectId: req.project._id,
      filePath: req.query.filePath,
    });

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
 * GET /api/agents/files/project/:id/version/:version?filePath=...
 * Fetch one specific historical version of a generated file.
 */
const getSpecificFileVersion = async (req, res, next) => {
  try {
    const file = await generatedFileService.getSpecificFileVersion({
      projectId: req.project._id,
      filePath: req.query.filePath,
      version: Number(req.params.version),
    });

    res.status(200).json({
      success: true,
      data: { file },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PUT /api/agents/files/project/:id/save
 * Save manual user edits made inside Monaco Editor as a new file version.
 */
const saveManualFileEdit = async (req, res, next) => {
  try {
    const file = await generatedFileService.saveManualFileEdit({
      project: req.project,
      user: req.user,
      filePath: req.body.filePath,
      content: req.body.content,
      language: req.body.language,
      changeSummary: req.body.changeSummary,
    });

    res.status(200).json({
      success: true,
      message: `Saved ${file.filePath} as version v${file.version}.`,
      data: { file },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/agents/files/project/:id/apply-proposed
 * Save user-approved overwrite or regeneration proposals as new file versions.
 */
const applyProposedFiles = async (req, res, next) => {
  try {
    const savedFiles = await generatedFileService.applyApprovedFileUpdates({
      project: req.project,
      user: req.user,
      taskId: req.body.taskId,
      agentRunId: req.body.agentRunId,
      generationSummary: req.body.generationSummary,
      files: req.body.files,
    });

    res.status(200).json({
      success: true,
      message: `Saved ${savedFiles.length} approved file update(s) as new version(s).`,
      data: { files: savedFiles },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/agents/files/project/:id/regenerate
 * Ask the Developer Agent to propose modifications to an existing generated file.
 */
const regenerateFile = async (req, res, next) => {
  try {
    const result = await orchestrator.startFileRegenerationRun({
      project: req.project,
      user: req.user,
      filePath: req.body.filePath,
      modificationRequest: req.body.modificationRequest,
      currentContent: req.body.currentContent,
      taskId: req.body.taskId,
    });

    res.status(200).json({
      success: true,
      message: 'Proposed file revision generated. Review changes before saving.',
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/agents/files/project/:id/restore
 * Restore a previous file version by saving its content as a new sequential version.
 */
const restoreFileVersion = async (req, res, next) => {
  try {
    const file = await generatedFileService.restoreFileVersion({
      project: req.project,
      user: req.user,
      filePath: req.body.filePath,
      targetVersion: req.body.targetVersion,
    });

    res.status(200).json({
      success: true,
      message: `Restored ${file.filePath} into new version v${file.version}.`,
      data: { file },
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  generateTaskCode,
  listProjectFiles,
  getGeneratedFileById,
  getFileVersionHistory,
  getSpecificFileVersion,
  saveManualFileEdit,
  applyProposedFiles,
  regenerateFile,
  restoreFileVersion,
};
