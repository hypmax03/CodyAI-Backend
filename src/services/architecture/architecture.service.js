/**
 * Architecture Persistence & Versioning Service
 * Manages immutable ArchitectureVersion records in MongoDB (`v1`, `v2`, `v3`...),
 * protects approved architectures from silent overwrites, handles safe version restoration,
 * and computes readable version-to-version structural diffs.
 */
const { ArchitectureVersion } = require('../../models');
const AppError = require('../../utils/AppError');
const { architectureOutputSchema } = require('../../validators/architecture.validator');

/**
 * Save a newly generated (or regenerated) architecture strictly as a "draft" version.
 * Never overwrites an already-approved Project.architecture snapshot automatically.
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project - Authorized Project document.
 * @param {object} params.user - Authenticated User document.
 * @param {import('mongoose').Types.ObjectId|null} params.agentRunId - Associated AgentRun ID.
 * @param {object} params.architectureData - Zod-validated architecture JSON.
 * @returns {Promise<object>} Created ArchitectureVersion JSON record.
 */
const createDraftArchitectureVersion = async ({
  project,
  user,
  agentRunId,
  architectureData,
}) => {
  const latestDoc = await ArchitectureVersion.findOne({ project: project._id })
    .sort({ version: -1 })
    .select('version');

  const nextVersion = latestDoc ? latestDoc.version + 1 : 1;

  const created = await ArchitectureVersion.create({
    project: project._id,
    agentRun: agentRunId || null,
    version: nextVersion,
    architectureData,
    generationSummary: architectureData.generationSummary || '',
    approvalStatus: 'draft',
    createdBy: user._id,
  });

  return created.toJSON();
};

/**
 * Retrieve the latest architecture version, active approved version (if any),
 * and version count for an authorized project.
 *
 * @param {import('mongoose').Document} project - Authorized Project document.
 * @returns {Promise<{ project: object, latestArchitecture: object|null, approvedArchitecture: object|null, totalVersions: number }>}
 */
const getLatestArchitecture = async (project) => {
  const [latestDoc, approvedDoc, totalVersions] = await Promise.all([
    ArchitectureVersion.findOne({ project: project._id })
      .populate('createdBy', 'name email')
      .populate('approvedBy', 'name email')
      .sort({ version: -1 }),
    ArchitectureVersion.findOne({
      project: project._id,
      approvalStatus: 'approved',
    })
      .populate('createdBy', 'name email')
      .populate('approvedBy', 'name email')
      .sort({ version: -1 }),
    ArchitectureVersion.countDocuments({ project: project._id }),
  ]);

  return {
    project: project.toJSON(),
    latestArchitecture: latestDoc ? latestDoc.toJSON() : null,
    approvedArchitecture: approvedDoc ? approvedDoc.toJSON() : null,
    totalVersions,
  };
};

/**
 * List all saved architecture versions for a project, newest first.
 *
 * @param {import('mongoose').Types.ObjectId|string} projectId - Project ID.
 * @returns {Promise<Array<object>>} Ordered list of ArchitectureVersion JSON objects.
 */
const listArchitectureHistory = async (projectId) => {
  const versions = await ArchitectureVersion.find({ project: projectId })
    .populate('createdBy', 'name email')
    .populate('approvedBy', 'name email')
    .sort({ version: -1 });

  return versions.map((doc) => doc.toJSON());
};

/**
 * Retrieve one exact architecture version for a project.
 *
 * @param {object} params
 * @param {import('mongoose').Types.ObjectId|string} params.projectId - Project ID.
 * @param {number} params.version - Version number (1, 2, ...).
 * @returns {Promise<object>} ArchitectureVersion JSON record.
 */
const getArchitectureByVersion = async ({ projectId, version }) => {
  const doc = await ArchitectureVersion.findOne({
    project: projectId,
    version,
  })
    .populate('createdBy', 'name email')
    .populate('approvedBy', 'name email');

  if (!doc) {
    throw new AppError(
      `Architecture version v${version} was not found for this project.`,
      404,
      'ARCHITECTURE_VERSION_NOT_FOUND'
    );
  }

  return doc.toJSON();
};

/**
 * Explicitly approve a generated or restored architecture version and copy it to Project.architecture.
 * Requires confirmReplaceApproved=true if a different version is already approved.
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project - Authorized Project document.
 * @param {object} params.user - Authenticated User document.
 * @param {number} params.version - Version number being approved.
 * @param {boolean} [params.confirmReplaceApproved=false] - User confirmation when superseding an existing approval.
 * @returns {Promise<{ approvedRecord: object, project: object }>}
 */
const approveArchitectureVersion = async ({
  project,
  user,
  version,
  confirmReplaceApproved = false,
}) => {
  const targetDoc = await ArchitectureVersion.findOne({
    project: project._id,
    version,
  });

  if (!targetDoc) {
    throw new AppError(
      `Architecture version v${version} was not found.`,
      404,
      'ARCHITECTURE_VERSION_NOT_FOUND'
    );
  }

  const existingApproved = await ArchitectureVersion.findOne({
    project: project._id,
    approvalStatus: 'approved',
  });

  if (
    existingApproved &&
    existingApproved.version !== version &&
    !confirmReplaceApproved
  ) {
    throw new AppError(
      `Architecture v${existingApproved.version} is already approved. Confirm replacement before switching to v${version}.`,
      409,
      'APPROVAL_CONFIRMATION_REQUIRED'
    );
  }

  const validated = architectureOutputSchema.safeParse(targetDoc.architectureData);
  if (!validated.success) {
    throw new AppError(
      'Stored architecture failed schema validation before approval.',
      400,
      'VALIDATION_ERROR',
      validated.error.flatten().fieldErrors
    );
  }

  // Mark any previously approved version back to draft so only one version is active-approved.
  if (existingApproved && existingApproved.version !== version) {
    existingApproved.approvalStatus = 'draft';
    await existingApproved.save();
  }

  const approvedAt = new Date();
  targetDoc.approvalStatus = 'approved';
  targetDoc.approvedBy = user._id;
  targetDoc.approvedAt = approvedAt;
  await targetDoc.save();

  project.architecture = validated.data;
  project.architectureVersion = targetDoc.version;
  project.architectureApprovedAt = approvedAt;
  project.currentStage = 'architecture_approved';
  await project.save();

  await targetDoc.populate([
    { path: 'createdBy', select: 'name email' },
    { path: 'approvedBy', select: 'name email' },
  ]);

  return {
    approvedRecord: targetDoc.toJSON(),
    project: project.toJSON(),
  };
};

/**
 * Restore an older architecture version by copying its data into a brand-new "draft" version (latest + 1).
 * Preserves complete immutable version history and does not disturb the active approved version.
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project - Authorized Project document.
 * @param {object} params.user - Authenticated User document.
 * @param {number} params.targetVersion - Historical version number to restore.
 * @returns {Promise<object>} Newly created ArchitectureVersion JSON document.
 */
const restoreArchitectureVersion = async ({ project, user, targetVersion }) => {
  const targetDoc = await ArchitectureVersion.findOne({
    project: project._id,
    version: targetVersion,
  });

  if (!targetDoc) {
    throw new AppError(
      `Target architecture version v${targetVersion} was not found.`,
      404,
      'ARCHITECTURE_VERSION_NOT_FOUND'
    );
  }

  const validated = architectureOutputSchema.safeParse(targetDoc.architectureData);
  if (!validated.success) {
    throw new AppError(
      'Target architecture version is invalid and cannot be restored.',
      400,
      'VALIDATION_ERROR'
    );
  }

  const latestDoc = await ArchitectureVersion.findOne({ project: project._id })
    .sort({ version: -1 })
    .select('version');

  const nextVersion = latestDoc ? latestDoc.version + 1 : 1;

  const restored = await ArchitectureVersion.create({
    project: project._id,
    agentRun: targetDoc.agentRun,
    version: nextVersion,
    architectureData: validated.data,
    generationSummary: `Restored architecture snapshot from version v${targetVersion}.`,
    approvalStatus: 'draft',
    restoredFromVersion: targetVersion,
    createdBy: user._id,
  });

  await restored.populate('createdBy', 'name email');
  return restored.toJSON();
};

/**
 * Compare two saved architecture versions and summarize added/removed components and connections.
 *
 * @param {object} params
 * @param {import('mongoose').Types.ObjectId|string} params.projectId - Project ID.
 * @param {number} params.baseVersion - Earlier version number.
 * @param {number} params.targetVersion - Newer/compared version number.
 * @returns {Promise<object>} Component & relationship delta summary.
 */
const compareArchitectureVersions = async ({
  projectId,
  baseVersion,
  targetVersion,
}) => {
  const [baseDoc, targetDoc] = await Promise.all([
    getArchitectureByVersion({ projectId, version: baseVersion }),
    getArchitectureByVersion({ projectId, version: targetVersion }),
  ]);

  const baseComponents = new Map(
    (baseDoc.architectureData.components || []).map((c) => [c.id, c])
  );
  const targetComponents = new Map(
    (targetDoc.architectureData.components || []).map((c) => [c.id, c])
  );

  const addedComponents = [];
  const removedComponents = [];

  for (const [id, comp] of targetComponents.entries()) {
    if (!baseComponents.has(id)) {
      addedComponents.push({ id: comp.id, name: comp.name, type: comp.type });
    }
  }
  for (const [id, comp] of baseComponents.entries()) {
    if (!targetComponents.has(id)) {
      removedComponents.push({ id: comp.id, name: comp.name, type: comp.type });
    }
  }

  return {
    baseVersion,
    targetVersion,
    addedComponents,
    removedComponents,
    baseComponentCount: baseComponents.size,
    targetComponentCount: targetComponents.size,
    baseRelationshipCount: (baseDoc.architectureData.relationships || []).length,
    targetRelationshipCount: (targetDoc.architectureData.relationships || []).length,
    styleChanged:
      baseDoc.architectureData.architectureStyle !==
      targetDoc.architectureData.architectureStyle,
  };
};

module.exports = {
  createDraftArchitectureVersion,
  getLatestArchitecture,
  listArchitectureHistory,
  getArchitectureByVersion,
  approveArchitectureVersion,
  restoreArchitectureVersion,
  compareArchitectureVersions,
};
