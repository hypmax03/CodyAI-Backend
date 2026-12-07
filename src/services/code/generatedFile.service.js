/**
 * GeneratedFile Persistence & Versioning Service
 * Manages non-destructive file versioning in MongoDB for AI-generated code,
 * manual Monaco Editor edits, AI-regenerated revisions, and version restorations.
 * Why: Existing files are NEVER overwritten silently; any conflict or AI revision is
 * returned as a proposal until the user explicitly approves saving version + 1.
 */
const { GeneratedFile, Project } = require('../../models');
const AppError = require('../../utils/AppError');
const {
  assertSafeWorkspacePath,
  inferLanguageFromPath,
} = require('../../utils/pathSecurity');

/**
 * Fetch the latest saved version of every distinct filePath belonging to a project.
 * Also attaches totalVersions count for each file so the Studio UI knows its history depth.
 *
 * @param {import('mongoose').Types.ObjectId|string} projectId - Project ID.
 * @returns {Promise<Array<object>>} Sorted list of latest GeneratedFile JSON records.
 */
const listLatestProjectFiles = async (projectId) => {
  const allDocs = await GeneratedFile.find({ project: projectId }).sort({
    filePath: 1,
    version: -1,
  });

  const latestByPath = new Map();
  const versionCounts = new Map();

  for (const doc of allDocs) {
    versionCounts.set(doc.filePath, (versionCounts.get(doc.filePath) || 0) + 1);
    if (!latestByPath.has(doc.filePath)) {
      latestByPath.set(doc.filePath, doc.toJSON());
    }
  }

  return Array.from(latestByPath.values()).map((file) => ({
    ...file,
    totalVersions: versionCounts.get(file.filePath) || 1,
  }));
};

/**
 * Fetch a focused subset of existing files to give Gemini compact architecture context.
 * Prioritizes files explicitly selected by the user, or the most recently updated files.
 *
 * @param {import('mongoose').Types.ObjectId|string} projectId - Project ID.
 * @param {string[]} [requestedPaths] - Optional file paths requested as context.
 * @returns {Promise<{ allFilePaths: string[], contextFiles: Array<object> }>}
 */
const getFocusedContextFiles = async (projectId, requestedPaths = []) => {
  const latestFiles = await listLatestProjectFiles(projectId);
  const allFilePaths = latestFiles.map((file) => file.filePath);

  const normalizedRequested = new Set(
    requestedPaths.map((p) => assertSafeWorkspacePath(p).normalizedPath)
  );

  // Pick explicitly selected files first; otherwise include up to 4 recent files (snippet-trimmed).
  const prioritized =
    normalizedRequested.size > 0
      ? latestFiles.filter((file) => normalizedRequested.has(file.filePath))
      : latestFiles
          .slice()
          .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
          .slice(0, 4);

  const contextFiles = prioritized.map((file) => ({
    filePath: file.filePath,
    language: file.language,
    purpose: file.purpose || '',
    contentSnippet:
      file.content.length > 2200
        ? `${file.content.slice(0, 2200)}\n/* ... truncated for prompt focus ... */`
        : file.content,
  }));

  return {
    allFilePaths,
    contextFiles,
  };
};

/**
 * Partition AI-generated files into:
 * - brandNewFiles: paths that do NOT exist yet in MongoDB (safe to save as version 1)
 * - conflictingFiles: paths that ALREADY exist (returned as proposals for user confirmation)
 *
 * @param {import('mongoose').Types.ObjectId|string} projectId - Project ID.
 * @param {Array<object>} generatedFiles - Zod-validated files returned by Gemini.
 * @returns {Promise<{ brandNewFiles: Array<object>, conflictingFiles: Array<object> }>}
 */
const partitionGeneratedFilesByExistence = async (projectId, generatedFiles) => {
  const latestFiles = await listLatestProjectFiles(projectId);
  const existingMap = new Map(latestFiles.map((file) => [file.filePath, file]));

  const brandNewFiles = [];
  const conflictingFiles = [];

  for (const candidate of generatedFiles) {
    const { normalizedPath, fileName } = assertSafeWorkspacePath(candidate.filePath);
    const sanitized = {
      ...candidate,
      filePath: normalizedPath,
      fileName: candidate.fileName || fileName,
      language: candidate.language || inferLanguageFromPath(normalizedPath),
    };

    const existing = existingMap.get(normalizedPath);
    if (existing) {
      conflictingFiles.push({
        filePath: normalizedPath,
        existingFile: {
          _id: existing._id,
          version: existing.version,
          language: existing.language,
          content: existing.content,
          editSource: existing.editSource,
          updatedAt: existing.updatedAt,
        },
        proposedFile: sanitized,
      });
    } else {
      brandNewFiles.push(sanitized);
    }
  }

  return { brandNewFiles, conflictingFiles };
};

/**
 * Save brand-new generated files (paths with no prior version) as version 1 in MongoDB.
 *
 * @param {object} params
 * @param {import('mongoose').Types.ObjectId|string} params.projectId
 * @param {string} params.taskId
 * @param {import('mongoose').Types.ObjectId|string|null} params.agentRunId
 * @param {import('mongoose').Types.ObjectId|string} params.userId
 * @param {string} params.generationSummary
 * @param {Array<object>} params.files - New files verified not to exist yet.
 * @returns {Promise<Array<object>>} Created GeneratedFile JSON documents.
 */
const createInitialGeneratedFiles = async ({
  projectId,
  taskId,
  agentRunId,
  userId,
  generationSummary,
  files,
}) => {
  if (!files || files.length === 0) {
    return [];
  }

  const docsToInsert = files.map((file) => {
    const { normalizedPath, fileName } = assertSafeWorkspacePath(file.filePath);
    return {
      project: projectId,
      agentRun: agentRunId || null,
      taskId: file.relatedTaskId || taskId || null,
      filePath: normalizedPath,
      fileName: file.fileName || fileName,
      language: file.language || inferLanguageFromPath(normalizedPath),
      content: file.content,
      purpose: file.purpose || '',
      dependencies: Array.isArray(file.dependencies) ? file.dependencies : [],
      version: 1,
      generationSummary: generationSummary || '',
      changeSummary: 'Initial AI code generation.',
      editSource: 'ai_generated',
      reviewStatus: 'pending',
      createdBy: userId,
    };
  });

  const created = await GeneratedFile.insertMany(docsToInsert);
  return created.map((doc) => ({
    ...doc.toJSON(),
    totalVersions: 1,
  }));
};

/**
 * Persist user-approved proposed updates as new sequential versions (latestVersion + 1).
 * Never mutates or deletes prior versions.
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project - Authorized Project document.
 * @param {object} params.user - Authenticated User document.
 * @param {string} [params.taskId] - Optional task ID context.
 * @param {string} [params.agentRunId] - Optional AgentRun ID context.
 * @param {string} [params.generationSummary] - Summary of why these updates were created.
 * @param {Array<object>} params.files - Approved overwrite proposals.
 * @returns {Promise<Array<object>>} Newly saved GeneratedFile JSON records.
 */
const applyApprovedFileUpdates = async ({
  project,
  user,
  taskId,
  agentRunId,
  generationSummary,
  files,
}) => {
  const savedRecords = [];

  for (const item of files) {
    const { normalizedPath, fileName } = assertSafeWorkspacePath(item.filePath);
    const latestDoc = await GeneratedFile.findOne({
      project: project._id,
      filePath: normalizedPath,
    }).sort({ version: -1 });

    const nextVersion = latestDoc ? latestDoc.version + 1 : 1;

    const newRecord = await GeneratedFile.create({
      project: project._id,
      agentRun: agentRunId || latestDoc?.agentRun || null,
      taskId: item.relatedTaskId || taskId || latestDoc?.taskId || null,
      filePath: normalizedPath,
      fileName: item.fileName || fileName,
      language:
        item.language ||
        latestDoc?.language ||
        inferLanguageFromPath(normalizedPath),
      content: item.content,
      purpose: item.purpose ?? latestDoc?.purpose ?? '',
      dependencies:
        Array.isArray(item.dependencies) && item.dependencies.length > 0
          ? item.dependencies
          : latestDoc?.dependencies || [],
      version: nextVersion,
      generationSummary:
        generationSummary || latestDoc?.generationSummary || '',
      changeSummary:
        item.changeSummary || 'User approved proposed AI update.',
      editSource: item.editSource || 'ai_generated',
      reviewStatus: 'approved',
      createdBy: user._id,
    });

    savedRecords.push({
      ...newRecord.toJSON(),
      totalVersions: nextVersion,
    });
  }

  return savedRecords;
};

/**
 * Fetch a single GeneratedFile document by ID and enforce project ownership/admin role.
 *
 * @param {object} params
 * @param {string} params.fileId - MongoDB ObjectId of the GeneratedFile record.
 * @param {object} params.user - Authenticated User from req.user.
 * @returns {Promise<object>} Authorized GeneratedFile JSON with totalVersions.
 */
const getGeneratedFileById = async ({ fileId, user }) => {
  const fileDoc = await GeneratedFile.findById(fileId);
  if (!fileDoc) {
    throw new AppError('Generated file not found.', 404, 'GENERATED_FILE_NOT_FOUND');
  }

  const project = await Project.findById(fileDoc.project).select('owner name');
  if (!project) {
    throw new AppError('Associated project not found.', 404, 'PROJECT_NOT_FOUND');
  }

  const isOwner = project.owner.toString() === user._id.toString();
  const isAdmin = user.role === 'admin';
  if (!isOwner && !isAdmin) {
    throw new AppError(
      'You do not have permission to access files for this project.',
      403,
      'FORBIDDEN'
    );
  }

  const totalVersions = await GeneratedFile.countDocuments({
    project: fileDoc.project,
    filePath: fileDoc.filePath,
  });

  return {
    ...fileDoc.toJSON(),
    totalVersions,
  };
};

/**
 * Retrieve the complete version history for a specific project file path (newest version first).
 *
 * @param {object} params
 * @param {import('mongoose').Types.ObjectId|string} params.projectId
 * @param {string} params.filePath
 * @returns {Promise<Array<object>>} Ordered version records.
 */
const getFileVersionHistory = async ({ projectId, filePath }) => {
  const { normalizedPath } = assertSafeWorkspacePath(filePath);
  const versions = await GeneratedFile.find({
    project: projectId,
    filePath: normalizedPath,
  })
    .populate('createdBy', 'name email')
    .sort({ version: -1 });

  if (versions.length === 0) {
    throw new AppError(
      `No generated file found at path "${normalizedPath}".`,
      404,
      'GENERATED_FILE_NOT_FOUND'
    );
  }

  return versions.map((doc) => doc.toJSON());
};

/**
 * Retrieve one exact version of a generated file for a project.
 *
 * @param {object} params
 * @param {import('mongoose').Types.ObjectId|string} params.projectId
 * @param {string} params.filePath
 * @param {number} params.version
 * @returns {Promise<object>} Version document JSON.
 */
const getSpecificFileVersion = async ({ projectId, filePath, version }) => {
  const { normalizedPath } = assertSafeWorkspacePath(filePath);
  const versionDoc = await GeneratedFile.findOne({
    project: projectId,
    filePath: normalizedPath,
    version,
  }).populate('createdBy', 'name email');

  if (!versionDoc) {
    throw new AppError(
      `Version v${version} was not found for "${normalizedPath}".`,
      404,
      'FILE_VERSION_NOT_FOUND'
    );
  }

  const totalVersions = await GeneratedFile.countDocuments({
    project: projectId,
    filePath: normalizedPath,
  });

  return {
    ...versionDoc.toJSON(),
    totalVersions,
  };
};

/**
 * Save manual edits made by a user in Monaco Editor as a brand-new version (latest + 1).
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project - Authorized Project document.
 * @param {object} params.user - Authenticated User document.
 * @param {string} params.filePath - Relative file path being edited.
 * @param {string} params.content - Edited code content from Monaco Editor.
 * @param {string} [params.language] - Optional language override.
 * @param {string} [params.changeSummary] - Description of manual edit.
 * @returns {Promise<object>} Newly saved GeneratedFile JSON record.
 */
const saveManualFileEdit = async ({
  project,
  user,
  filePath,
  content,
  language,
  changeSummary,
}) => {
  const { normalizedPath, fileName } = assertSafeWorkspacePath(filePath);
  const latestDoc = await GeneratedFile.findOne({
    project: project._id,
    filePath: normalizedPath,
  }).sort({ version: -1 });

  if (!latestDoc) {
    throw new AppError(
      `Cannot save edit because "${normalizedPath}" has not been generated in this project yet.`,
      404,
      'GENERATED_FILE_NOT_FOUND'
    );
  }

  const nextVersion = latestDoc.version + 1;
  const savedDoc = await GeneratedFile.create({
    project: project._id,
    agentRun: latestDoc.agentRun,
    taskId: latestDoc.taskId,
    filePath: normalizedPath,
    fileName: latestDoc.fileName || fileName,
    language: language || latestDoc.language || inferLanguageFromPath(normalizedPath),
    content,
    purpose: latestDoc.purpose,
    dependencies: latestDoc.dependencies,
    version: nextVersion,
    generationSummary: latestDoc.generationSummary,
    changeSummary: changeSummary || 'Manual edit saved in Code Generation Studio.',
    editSource: 'user_edited',
    reviewStatus: 'approved',
    createdBy: user._id,
  });

  return {
    ...savedDoc.toJSON(),
    totalVersions: nextVersion,
  };
};

/**
 * Restore an older file version by copying its content into a new latest version (latest + 1).
 * Why: Keeping history append-only means even a restore can be undone safely.
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project - Authorized Project document.
 * @param {object} params.user - Authenticated User document.
 * @param {string} params.filePath - Target relative file path.
 * @param {number} params.targetVersion - Historical version number to restore.
 * @returns {Promise<object>} Newly created version document JSON.
 */
const restoreFileVersion = async ({ project, user, filePath, targetVersion }) => {
  const { normalizedPath } = assertSafeWorkspacePath(filePath);
  const targetDoc = await GeneratedFile.findOne({
    project: project._id,
    filePath: normalizedPath,
    version: targetVersion,
  });

  if (!targetDoc) {
    throw new AppError(
      `Target version v${targetVersion} was not found for "${normalizedPath}".`,
      404,
      'FILE_VERSION_NOT_FOUND'
    );
  }

  const latestDoc = await GeneratedFile.findOne({
    project: project._id,
    filePath: normalizedPath,
  }).sort({ version: -1 });

  const nextVersion = latestDoc ? latestDoc.version + 1 : 1;
  const restoredDoc = await GeneratedFile.create({
    project: project._id,
    agentRun: targetDoc.agentRun,
    taskId: targetDoc.taskId,
    filePath: normalizedPath,
    fileName: targetDoc.fileName,
    language: targetDoc.language,
    content: targetDoc.content,
    purpose: targetDoc.purpose,
    dependencies: targetDoc.dependencies,
    version: nextVersion,
    generationSummary: targetDoc.generationSummary,
    changeSummary: `Restored content from version v${targetVersion}.`,
    editSource: 'version_restored',
    reviewStatus: 'pending',
    createdBy: user._id,
  });

  return {
    ...restoredDoc.toJSON(),
    totalVersions: nextVersion,
  };
};

module.exports = {
  listLatestProjectFiles,
  getFocusedContextFiles,
  partitionGeneratedFilesByExistence,
  createInitialGeneratedFiles,
  applyApprovedFileUpdates,
  getGeneratedFileById,
  getFileVersionHistory,
  getSpecificFileVersion,
  saveManualFileEdit,
  restoreFileVersion,
};
