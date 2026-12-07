/**
 * AI Agent Execution Service
 * Coordinates agent runs, verifies project ownership before linking AI outputs,
 * persists AgentRun execution history in MongoDB, and saves user-approved specifications.
 */
const { AgentRun, Project } = require('../../models');
const AppError = require('../../utils/AppError');
const requirementAgent = require('./agents/requirement.agent');
const { emitRunLifecycleEvent } = require('../socket/socket.service');
const { requirementAnalysisOutputSchema } = require('../../validators/requirement.validator');

/**
 * Convert normalized provider usage OR Gemini SDK usageMetadata into our AgentRun tokenUsage shape.
 *
 * @param {object|null} usageMetadata - Normalized { inputTokens, outputTokens, totalTokens } or raw SDK metadata.
 * @returns {{ promptTokens: number|null, candidatesTokens: number|null, totalTokens: number|null }}
 */
const extractTokenUsage = (usageMetadata) => {
  if (!usageMetadata) {
    return {
      promptTokens: null,
      candidatesTokens: null,
      totalTokens: null,
    };
  }

  return {
    promptTokens:
      usageMetadata.inputTokens ?? usageMetadata.promptTokenCount ?? null,
    candidatesTokens:
      usageMetadata.outputTokens ?? usageMetadata.candidatesTokenCount ?? null,
    totalTokens:
      usageMetadata.totalTokens ?? usageMetadata.totalTokenCount ?? null,
  };
};

/**
 * Verify that an optional projectId exists and belongs to the authenticated user (or admin).
 *
 * @param {string|undefined} projectId - Optional project ID supplied by the client.
 * @param {object} user - Authenticated User document.
 * @returns {Promise<import('mongoose').Document|null>} Authorized Project or null.
 */
const verifyOptionalOwnedProject = async (projectId, user) => {
  if (!projectId) {
    return null;
  }

  const project = await Project.findById(projectId);
  if (!project) {
    throw new AppError('Target project not found.', 404, 'PROJECT_NOT_FOUND');
  }

  const isOwner = project.owner.toString() === user._id.toString();
  const isAdmin = user.role === 'admin';
  if (!isOwner && !isAdmin) {
    throw new AppError(
      'You do not have permission to run AI analysis for this project.',
      403,
      'FORBIDDEN'
    );
  }

  return project;
};

/**
 * Resolve effective Gemini model, temperature, and style guidance by combining:
 * 1. Per-project AI overrides (when configured),
 * 2. Signed-in user AI preferences, and
 * 3. Safe agent defaults.
 *
 * @param {object} params
 * @param {object} [params.user] - Authenticated User document.
 * @param {object|null} [params.project] - Optional Project document.
 * @param {number} [params.fallbackTemperature=0.25] - Default temperature for the calling agent.
 * @returns {{ model: string|undefined, temperature: number, instructionSuffix: string }}
 */
const resolveEffectiveAiConfig = ({
  user,
  project = null,
  fallbackTemperature = 0.25,
}) => {
  const userPrefs = user?.aiPreferences || {};
  const projectPrefs = project?.aiPreferences || {};

  const model =
    (projectPrefs.preferredModel && projectPrefs.preferredModel.trim()) ||
    (userPrefs.preferredModel && userPrefs.preferredModel.trim()) ||
    undefined;

  const temperature =
    projectPrefs.temperature !== null && projectPrefs.temperature !== undefined
      ? projectPrefs.temperature
      : userPrefs.temperature !== undefined && userPrefs.temperature !== null
        ? userPrefs.temperature
        : fallbackTemperature;

  const notes = [];
  if (userPrefs.responseStyle === 'concise') {
    notes.push('Response preference: keep descriptions and explanations concise.');
  } else if (userPrefs.responseStyle === 'detailed') {
    notes.push('Response preference: provide thorough, detailed engineering explanations.');
  }

  if (projectPrefs.customInstructions && projectPrefs.customInstructions.trim()) {
    notes.push(`Project AI preference: ${projectPrefs.customInstructions.trim()}`);
  }

  return {
    model,
    temperature,
    instructionSuffix: notes.join('\n'),
  };
};

/**
 * Run the Requirement Analyzer Agent, record execution telemetry in AgentRun,
 * and return the structured analysis for user review (never overwriting Project.specifications automatically).
 *
 * @param {object} params
 * @param {object} params.user - Authenticated User from req.user.
 * @param {object} params.input - Validated requirement input payload.
 * @returns {Promise<{ analysis: object, run: object, model: string, usageMetadata: object|null }>}
 */
const runRequirementAnalysis = async ({ user, input }) => {
  const project = await verifyOptionalOwnedProject(input.projectId, user);
  const aiConfig = resolveEffectiveAiConfig({
    user,
    project,
    fallbackTemperature: 0.3,
  });
  const startedAt = new Date();

  // Create an AgentRun record immediately with status "running" so failures are also audited.
  const runRecord = await AgentRun.create({
    project: project ? project._id : null,
    triggeredBy: user._id,
    agentName: 'requirement',
    status: 'running',
    inputContext: {
      projectIdea: input.projectIdea,
      applicationType: input.applicationType || null,
      targetPlatform: input.targetPlatform || null,
      preferredStack: input.preferredStack || null,
      additionalRequirements: input.additionalRequirements || null,
    },
    startedAt,
  });

  emitRunLifecycleEvent(
    runRecord,
    'agent:run:started',
    'running',
    'Requirement Analyzer Agent started.'
  );
  emitRunLifecycleEvent(
    runRecord,
    'agent:progress',
    'calling_gemini',
    'Analyzing application idea with Gemini and validating 18-section schema.'
  );

  try {
    const mergedAdditional = [input.additionalRequirements, aiConfig.instructionSuffix]
      .filter(Boolean)
      .join('\n\n');

    const result = await requirementAgent.run({
      ...input,
      ...(mergedAdditional ? { additionalRequirements: mergedAdditional } : {}),
      model: aiConfig.model,
      temperature: aiConfig.temperature,
    });
    const completedAt = new Date();

    runRecord.status = 'completed';
    runRecord.modelUsed = result.model;
    runRecord.outputArtifact = result.analysis;
    runRecord.tokenUsage = extractTokenUsage(result.usageMetadata);
    runRecord.completedAt = completedAt;
    runRecord.durationMs = completedAt.getTime() - startedAt.getTime();
    await runRecord.save();

    emitRunLifecycleEvent(
      runRecord,
      'agent:completed',
      'completed',
      'Requirement Analyzer Agent completed successfully.'
    );

    return {
      analysis: result.analysis,
      run: runRecord.toJSON(),
      model: result.model,
      usageMetadata: result.usageMetadata,
    };
  } catch (error) {
    const completedAt = new Date();
    runRecord.status = 'failed';
    runRecord.errorMessage = error.message || 'Requirement analysis failed.';
    runRecord.completedAt = completedAt;
    runRecord.durationMs = completedAt.getTime() - startedAt.getTime();
    await runRecord.save();

    emitRunLifecycleEvent(
      runRecord,
      'agent:failed',
      'failed',
      runRecord.errorMessage
    );

    throw error;
  }
};

/**
 * Fetch saved Requirement Analyzer execution history for an authorized project.
 *
 * @param {import('mongoose').Document} project - Authorized Project loaded by middleware.
 * @returns {Promise<Array<object>>} Most recent 20 requirement AgentRun documents.
 */
const getProjectRequirementHistory = async (project) => {
  const runs = await AgentRun.find({
    project: project._id,
    agentName: 'requirement',
  })
    .sort({ createdAt: -1 })
    .limit(20);

  return runs.map((run) => run.toJSON());
};

/**
 * Save user-approved requirement specifications onto the Project document.
 * Validates the specifications with Zod first so unvalidated data is never persisted.
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project - Authorized Project document.
 * @param {object} params.analysis - Structured 18-section requirement analysis.
 * @param {string} [params.runId] - Optional AgentRun ID being approved.
 * @returns {Promise<import('mongoose').Document>} Updated Project document.
 */
const approveProjectRequirements = async ({ project, analysis, runId }) => {
  const validated = requirementAnalysisOutputSchema.safeParse(analysis);
  if (!validated.success) {
    throw new AppError(
      'Approved specifications failed schema validation.',
      400,
      'VALIDATION_ERROR',
      validated.error.flatten().fieldErrors
    );
  }

  // If a runId was provided, ensure it belongs to this project before associating it.
  if (runId) {
    const run = await AgentRun.findOne({ _id: runId, project: project._id });
    if (!run) {
      throw new AppError(
        'Referenced agent run does not belong to this project.',
        404,
        'AGENT_RUN_NOT_FOUND'
      );
    }
  }

  project.specifications = validated.data;
  project.specificationsApprovedAt = new Date();
  project.currentStage = 'requirements_approved';
  await project.save();

  return project;
};

module.exports = {
  extractTokenUsage,
  resolveEffectiveAiConfig,
  runRequirementAnalysis,
  getProjectRequirementHistory,
  approveProjectRequirements,
};
