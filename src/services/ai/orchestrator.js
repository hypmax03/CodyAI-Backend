/**
 * Central AI Orchestrator
 * Coordinates specialized AI agents in controlled sequential stages, prevents duplicate
 * concurrent runs, tracks run status in MongoDB (pending -> running -> completed/failed/cancelled),
 * passes context between stages, and supports cancellation of in-flight executions.
 */
const {
  AgentRun,
  GeneratedFile,
  Project,
  ReviewResult,
  TestResult,
} = require('../../models');
const AppError = require('../../utils/AppError');
const logger = require('../../utils/logger');
const geminiService = require('./gemini.service');
const { extractTokenUsage, resolveEffectiveAiConfig } = require('./agent.service');
const { emitRunLifecycleEvent } = require('../socket/socket.service');
const {
  getFocusedContextFiles,
  listLatestProjectFiles,
  partitionGeneratedFilesByExistence,
  createInitialGeneratedFiles,
} = require('../code/generatedFile.service');
const {
  createDraftArchitectureVersion,
} = require('../architecture/architecture.service');
const qaWorkflowService = require('../qa/qaWorkflow.service');
const { assertSafeWorkspacePath } = require('../../utils/pathSecurity');

const requirementAgent = require('./agents/requirement.agent');
const plannerAgent = require('./agents/planner.agent');
const architectAgent = require('./agents/architect.agent');
const databaseAgent = require('./agents/database.agent');
const developerAgent = require('./agents/developer.agent');
const reviewerAgent = require('./agents/reviewer.agent');
const debuggerAgent = require('./agents/debugger.agent');
const testingAgent = require('./agents/testing.agent');

/**
 * Ordered list of all 8 specialized agents.
 * Future stages activate simply by setting agent.status = "ready" and implementing run().
 */
const PIPELINE_AGENTS = [
  requirementAgent,
  plannerAgent,
  architectAgent,
  databaseAgent,
  developerAgent,
  reviewerAgent,
  debuggerAgent,
  testingAgent,
];

const AGENT_REGISTRY = Object.fromEntries(
  PIPELINE_AGENTS.map((agent) => [agent.id, agent])
);

// Tracks active AbortController instances by AgentRun ID so running requests can be cancelled.
const activeRunControllers = new Map();

/**
 * Return architectural metadata for all 8 pipeline stages without calling Gemini.
 * Used by GET /api/health and GET /api/agents/status.
 *
 * @returns {{ aiService: object, stages: Array<object> }} Non-sensitive pipeline summary.
 */
const getPipelineBlueprint = () => {
  const stages = PIPELINE_AGENTS.map((agent) => ({
    id: agent.id,
    name: agent.name,
    stage: agent.stage,
    role: agent.role,
    status: agent.status,
  }));

  return {
    aiService: geminiService.getGeminiStatus(),
    stages,
  };
};

/**
 * Select a registered agent by ID and verify it is implemented and ready.
 *
 * @param {string} agentId - Registered agent key (e.g., "planner" or "developer").
 * @returns {object} Registered agent module.
 */
const getReadyAgent = (agentId) => {
  const agent = AGENT_REGISTRY[agentId];
  if (!agent) {
    throw new AppError(`Unknown agent "${agentId}".`, 404, 'AGENT_NOT_FOUND');
  }
  if (agent.status !== 'ready') {
    throw new AppError(
      `${agent.name} is not active yet in this milestone.`,
      501,
      'AGENT_NOT_IMPLEMENTED'
    );
  }
  return agent;
};

/**
 * Check whether the caller is the project owner or an Admin.
 *
 * @param {import('mongoose').Document} project - Project document.
 * @param {object} user - Authenticated User document.
 */
const assertProjectOwnership = (project, user) => {
  const ownerId = project.owner?._id
    ? project.owner._id.toString()
    : String(project.owner);
  const isOwner = ownerId === user._id.toString();
  const isAdmin = user.role === 'admin';

  if (!isOwner && !isAdmin) {
    throw new AppError(
      'You do not have permission to access orchestration runs for this project.',
      403,
      'FORBIDDEN'
    );
  }
};

/**
 * Shared orchestration lifecycle wrapper used by Planner and Developer runs.
 * Handles:
 * - Preventing duplicate pending/running runs for the same (project, agentName)
 * - Creating and transitioning AgentRun records in MongoDB
 * - Registering and cleaning up AbortController instances
 * - Emitting genuine Socket.IO lifecycle events (started, status, completed, failed, cancelled)
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project - Authorized Project document.
 * @param {object} params.user - Authenticated User document.
 * @param {string} params.agentName - Registered agent ID ("planner", "developer").
 * @param {string} params.duplicateMessage - Error message when a concurrent run is active.
 * @param {object} params.inputContext - Sanitized summary saved onto AgentRun.inputContext.
 * @param {string} params.pendingMessage - Socket message emitted when pending run is created.
 * @param {string} params.runningMessage - Socket message emitted when run transitions to running.
 * @param {string} params.completedMessage - Socket message emitted when run finishes cleanly.
 * @param {string} params.cancelledMessage - Socket message emitted when run is cancelled.
 * @param {(ctx: { runRecord: import('mongoose').Document, abortSignal: AbortSignal }) => Promise<{ model: string, usageMetadata: object|null, outputArtifact: object, payload: object }>} params.executeTask
 * @returns {Promise<object>} Result payload merged with sanitized AgentRun record.
 */
const executeManagedAgentRun = async ({
  project,
  user,
  agentName,
  duplicateMessage,
  inputContext,
  pendingMessage,
  runningMessage,
  completedMessage,
  cancelledMessage,
  executeTask,
}) => {
  const activeRun = await AgentRun.findOne({
    project: project._id,
    agentName,
    status: { $in: ['pending', 'running'] },
  });

  if (activeRun) {
    throw new AppError(duplicateMessage, 409, 'RUN_ALREADY_IN_PROGRESS');
  }

  const runRecord = await AgentRun.create({
    project: project._id,
    triggeredBy: user._id,
    agentName,
    status: 'pending',
    inputContext,
  });

  emitRunLifecycleEvent(runRecord, 'agent:run:started', 'pending', pendingMessage);

  const controller = new AbortController();
  activeRunControllers.set(runRecord._id.toString(), controller);

  const startedAt = new Date();
  runRecord.status = 'running';
  runRecord.startedAt = startedAt;
  await runRecord.save();
  emitRunLifecycleEvent(runRecord, 'agent:status:changed', 'running', runningMessage);

  try {
    const aiConfig = resolveEffectiveAiConfig({ user, project });
    const taskResult = await executeTask({
      runRecord,
      abortSignal: controller.signal,
      aiConfig,
    });

    // Reload status in case cancelRun() updated MongoDB while Gemini was returning.
    const latestStatusDoc = await AgentRun.findById(runRecord._id).select('status');
    if (controller.signal.aborted || latestStatusDoc?.status === 'cancelled') {
      throw new AppError(cancelledMessage, 499, 'RUN_CANCELLED');
    }

    const completedAt = new Date();
    runRecord.status = 'completed';
    runRecord.modelUsed = taskResult.model;
    runRecord.outputArtifact = taskResult.outputArtifact;
    runRecord.tokenUsage = extractTokenUsage(taskResult.usageMetadata);
    runRecord.completedAt = completedAt;
    runRecord.durationMs = completedAt.getTime() - startedAt.getTime();
    await runRecord.save();

    emitRunLifecycleEvent(runRecord, 'agent:completed', 'completed', completedMessage);

    return {
      ...taskResult.payload,
      run: runRecord.toJSON(),
      model: taskResult.model,
      usageMetadata: taskResult.usageMetadata,
    };
  } catch (error) {
    const endedAt = new Date();
    const wasCancelled =
      controller.signal.aborted ||
      error.code === 'GEMINI_CANCELLED' ||
      error.code === 'RUN_CANCELLED';

    if (wasCancelled) {
      runRecord.status = 'cancelled';
      runRecord.cancelledAt = endedAt;
      runRecord.errorMessage = 'Run cancelled by user.';
      runRecord.durationMs = endedAt.getTime() - startedAt.getTime();
      await runRecord.save();

      emitRunLifecycleEvent(runRecord, 'agent:cancelled', 'cancelled', cancelledMessage);
      throw new AppError(cancelledMessage, 499, 'RUN_CANCELLED');
    }

    runRecord.status = 'failed';
    runRecord.errorMessage = error.message || 'Agent execution failed.';
    runRecord.completedAt = endedAt;
    runRecord.durationMs = endedAt.getTime() - startedAt.getTime();
    await runRecord.save();

    emitRunLifecycleEvent(runRecord, 'agent:failed', 'failed', runRecord.errorMessage);

    logger.warn('Orchestration run failed', {
      agentName,
      runId: runRecord._id.toString(),
      projectId: project._id.toString(),
      code: error.code,
    });

    throw error;
  } finally {
    activeRunControllers.delete(runRecord._id.toString());
  }
};

/**
 * Start a controlled Planner Agent run for an authorized project.
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project - Authorized Project document.
 * @param {object} params.user - Authenticated User from req.user.
 * @param {string} [params.planningNotes] - Optional planning constraints.
 * @returns {Promise<{ plan: object, run: object, project: object, model: string, usageMetadata: object|null }>}
 */
const startPlanningRun = async ({ project, user, planningNotes = '' }) => {
  if (!project.specifications || typeof project.specifications !== 'object') {
    throw new AppError(
      'Approve project requirements in the Requirement Analyzer before generating a development plan.',
      400,
      'SPECIFICATIONS_REQUIRED'
    );
  }

  const planner = getReadyAgent('planner');

  return executeManagedAgentRun({
    project,
    user,
    agentName: planner.id,
    duplicateMessage: 'A planning run is already in progress for this project.',
    inputContext: {
      projectName: project.name,
      targetStack: project.targetStack,
      specificationsOverview: project.specifications.projectOverview || null,
      planningNotes: planningNotes || null,
    },
    pendingMessage: 'Planning orchestration run created.',
    runningMessage: 'Planner Agent started execution.',
    completedMessage: 'Planner Agent completed successfully.',
    cancelledMessage: 'Planning run was cancelled.',
    executeTask: async ({ runRecord, abortSignal, aiConfig }) => {
      emitRunLifecycleEvent(
        runRecord,
        'agent:progress',
        'calling_gemini',
        'Generating phased development plan via Gemini and validating with Zod.'
      );

      const mergedNotes = [planningNotes, aiConfig.instructionSuffix]
        .filter(Boolean)
        .join('\n\n');

      const result = await planner.run({
        project,
        specifications: project.specifications,
        planningNotes: mergedNotes,
        model: aiConfig.model,
        temperature: aiConfig.temperature,
        abortSignal,
      });

      const savedAt = new Date();
      project.developmentPlan = result.plan;
      project.planGeneratedAt = savedAt;
      project.currentStage = 'plan_generated';
      if (project.status === 'planning') {
        project.status = 'in_progress';
      }
      await project.save();

      emitRunLifecycleEvent(
        runRecord,
        'agent:progress',
        'plan_saved',
        'Development plan validated and saved to MongoDB.'
      );

      return {
        model: result.model,
        usageMetadata: result.usageMetadata,
        outputArtifact: result.plan,
        payload: {
          plan: result.plan,
          project: project.toJSON(),
        },
      };
    },
  });
};

/**
 * Start a Developer Agent orchestration run to generate code for one approved task.
 * Workflow:
 * 1. Verify approved specifications, development plan, and valid taskId exist.
 * 2. Gather focused context (only target task, dependencies, and selected/recent files).
 * 3. Generate structured JSON code via Gemini + validate with Zod.
 * 4. Partition new files (saved immediately as v1) vs existing files (returned as proposals for review).
 * 5. Emit genuine Socket.IO progress events at every real backend step.
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project - Authorized Project document.
 * @param {object} params.user - Authenticated User document.
 * @param {string} params.taskId - Target task identifier from project.developmentPlan.
 * @param {string} [params.instructions] - Optional developer notes.
 * @param {string[]} [params.relevantFilePaths] - Optional list of workspace paths to include as context.
 * @returns {Promise<object>} Generation summary, saved v1 files, proposed overwrite conflicts, and telemetry.
 */
const startDeveloperRun = async ({
  project,
  user,
  taskId,
  instructions = '',
  relevantFilePaths = [],
}) => {
  if (!project.specifications || typeof project.specifications !== 'object') {
    throw new AppError(
      'Approve project requirements before generating code.',
      400,
      'SPECIFICATIONS_REQUIRED'
    );
  }

  if (!project.developmentPlan || typeof project.developmentPlan !== 'object') {
    throw new AppError(
      'Generate a development plan before running the Developer Agent.',
      400,
      'DEVELOPMENT_PLAN_REQUIRED'
    );
  }

  const developer = getReadyAgent('developer');
  // Fail early with 404 PLAN_TASK_NOT_FOUND before creating an AgentRun if taskId does not exist.
  const taskPreview = developer.findTaskInDevelopmentPlan(
    project.developmentPlan,
    taskId
  );

  return executeManagedAgentRun({
    project,
    user,
    agentName: developer.id,
    duplicateMessage: 'A Developer Agent code generation run is already in progress for this project.',
    inputContext: {
      taskId: taskPreview.task.taskId,
      taskTitle: taskPreview.task.title,
      instructions: instructions || null,
      relevantFilePaths,
    },
    pendingMessage: `Developer Agent run queued for task ${taskPreview.task.taskId}.`,
    runningMessage: `Developer Agent started for task ${taskPreview.task.taskId}.`,
    completedMessage: `Developer Agent completed code generation for task ${taskPreview.task.taskId}.`,
    cancelledMessage: 'Developer Agent run was cancelled.',
    executeTask: async ({ runRecord, abortSignal, aiConfig }) => {
      emitRunLifecycleEvent(
        runRecord,
        'agent:progress',
        'analyzing_task',
        `Analyzing task "${taskPreview.task.title}" and existing workspace files.`
      );

      const { allFilePaths, contextFiles } = await getFocusedContextFiles(
        project._id,
        relevantFilePaths
      );

      emitRunLifecycleEvent(
        runRecord,
        'agent:progress',
        'generating_files',
        `Generating structured source files for ${taskPreview.task.taskId} via Gemini.`
      );

      const mergedInstructions = [instructions, aiConfig.instructionSuffix]
        .filter(Boolean)
        .join('\n\n');

      const result = await developer.run({
        project,
        specifications: project.specifications,
        developmentPlan: project.developmentPlan,
        taskId: taskPreview.task.taskId,
        instructions: mergedInstructions,
        existingFilePaths: allFilePaths,
        contextFiles,
        model: aiConfig.model,
        temperature: aiConfig.temperature,
        abortSignal,
      });

      emitRunLifecycleEvent(
        runRecord,
        'agent:progress',
        'validating_response',
        `Validated ${result.output.files.length} generated file(s) with Zod; checking for conflicts.`
      );

      const { brandNewFiles, conflictingFiles } =
        await partitionGeneratedFilesByExistence(project._id, result.output.files);

      let savedFiles = [];
      if (brandNewFiles.length > 0) {
        emitRunLifecycleEvent(
          runRecord,
          'agent:progress',
          'saving_files',
          `Saving ${brandNewFiles.length} new file(s) to MongoDB.`
        );

        savedFiles = await createInitialGeneratedFiles({
          projectId: project._id,
          taskId: taskPreview.task.taskId,
          agentRunId: runRecord._id,
          userId: user._id,
          generationSummary: result.output.generationSummary,
          files: brandNewFiles,
        });
      }

      if (savedFiles.length > 0) {
        project.currentStage = 'code_generated';
        await project.save();
      }

      return {
        model: result.model,
        usageMetadata: result.usageMetadata,
        outputArtifact: {
          taskId: taskPreview.task.taskId,
          generationSummary: result.output.generationSummary,
          filesCreated: savedFiles.map((f) => f.filePath),
          proposedConflicts: conflictingFiles.map((c) => c.filePath),
          implementationDecisions: result.output.implementationDecisions,
          requiredDependencies: result.output.requiredDependencies,
          potentialIssues: result.output.potentialIssues,
          verificationSteps: result.output.verificationSteps,
        },
        payload: {
          project: project.toJSON(),
          generation: {
            taskId: taskPreview.task.taskId,
            taskTitle: taskPreview.task.title,
            generationSummary: result.output.generationSummary,
            filesCreated: result.output.filesCreated,
            filesUpdated: result.output.filesUpdated,
            implementationDecisions: result.output.implementationDecisions,
            requiredDependencies: result.output.requiredDependencies,
            potentialIssues: result.output.potentialIssues,
            verificationSteps: result.output.verificationSteps,
          },
          savedFiles,
          proposedUpdates: conflictingFiles,
        },
      };
    },
  });
};

/**
 * Start a Developer Agent regeneration run to propose targeted modifications to an existing file.
 * Returns a proposed revision and diff context for explicit user review—never overwrites existing versions.
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project - Authorized Project document.
 * @param {object} params.user - Authenticated User document.
 * @param {string} params.filePath - Existing file path to revise.
 * @param {string} params.modificationRequest - Natural-language improvement instruction.
 * @param {string} [params.currentContent] - Optional active editor content (preserves unsaved user edits).
 * @param {string} [params.taskId] - Optional task ID context.
 * @returns {Promise<object>} Proposal comparing existing vs revised file plus AgentRun telemetry.
 */
const startFileRegenerationRun = async ({
  project,
  user,
  filePath,
  modificationRequest,
  currentContent,
  taskId,
}) => {
  const { normalizedPath } = assertSafeWorkspacePath(filePath);
  const existingDoc = await GeneratedFile.findOne({
    project: project._id,
    filePath: normalizedPath,
  }).sort({ version: -1 });

  if (!existingDoc) {
    throw new AppError(
      `Cannot regenerate "${normalizedPath}" because it has not been generated yet.`,
      404,
      'GENERATED_FILE_NOT_FOUND'
    );
  }

  const developer = getReadyAgent('developer');
  const existingJson = existingDoc.toJSON();
  const baseContent =
    typeof currentContent === 'string' && currentContent.length > 0
      ? currentContent
      : existingJson.content;

  return executeManagedAgentRun({
    project,
    user,
    agentName: developer.id,
    duplicateMessage: 'A Developer Agent run is already in progress for this project.',
    inputContext: {
      mode: 'regenerate_file',
      filePath: normalizedPath,
      baseVersion: existingJson.version,
      modificationRequest,
    },
    pendingMessage: `AI regeneration queued for ${normalizedPath}.`,
    runningMessage: `Developer Agent analyzing ${normalizedPath}.`,
    completedMessage: `AI revision proposal ready for ${normalizedPath}.`,
    cancelledMessage: 'File regeneration run was cancelled.',
    executeTask: async ({ runRecord, abortSignal, aiConfig }) => {
      emitRunLifecycleEvent(
        runRecord,
        'agent:progress',
        'generating_files',
        `Generating revised code proposal for ${normalizedPath} via Gemini.`
      );

      const result = await developer.regenerateFile({
        project,
        specifications: project.specifications || null,
        developmentPlan: project.developmentPlan || null,
        existingFile: existingJson,
        currentContent: baseContent,
        modificationRequest,
        taskId,
        model: aiConfig.model,
        temperature: aiConfig.temperature,
        abortSignal,
      });

      emitRunLifecycleEvent(
        runRecord,
        'agent:progress',
        'validating_response',
        `Validated proposed revision for ${normalizedPath}; awaiting user approval.`
      );

      return {
        model: result.model,
        usageMetadata: result.usageMetadata,
        outputArtifact: {
          mode: 'regenerate_file',
          filePath: normalizedPath,
          changeSummary: result.proposal.changeSummary,
          implementationDecisions: result.proposal.implementationDecisions,
          potentialIssues: result.proposal.potentialIssues,
          verificationSteps: result.proposal.verificationSteps,
        },
        payload: {
          proposal: {
            filePath: normalizedPath,
            existingFile: existingJson,
            baseContentUsed: baseContent,
            proposedFile: result.proposal,
          },
        },
      };
    },
  });
};

/**
 * List orchestration runs belonging to an authorized project, newest first.
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project - Authorized Project document.
 * @param {string} [params.agentName] - Optional agent filter (e.g., "planner", "developer").
 * @returns {Promise<Array<object>>} Sanitized AgentRun records.
 */
const listProjectRuns = async ({ project, agentName }) => {
  const filter = { project: project._id };
  if (agentName) {
    filter.agentName = agentName;
  }

  const runs = await AgentRun.find(filter).sort({ createdAt: -1 }).limit(30);
  return runs.map((run) => run.toJSON());
};

/**
 * Fetch one specific AgentRun by ID and verify the caller owns its parent project (or is Admin).
 *
 * @param {object} params
 * @param {string} params.runId - MongoDB ObjectId of the AgentRun.
 * @param {object} params.user - Authenticated User document.
 * @returns {Promise<import('mongoose').Document>} Authorized AgentRun document.
 */
const getRunById = async ({ runId, user }) => {
  const run = await AgentRun.findById(runId);
  if (!run) {
    throw new AppError('Orchestration run not found.', 404, 'RUN_NOT_FOUND');
  }

  if (run.project) {
    const project = await Project.findById(run.project);
    if (!project) {
      throw new AppError('Associated project not found.', 404, 'PROJECT_NOT_FOUND');
    }
    assertProjectOwnership(project, user);
  } else if (
    run.triggeredBy.toString() !== user._id.toString() &&
    user.role !== 'admin'
  ) {
    throw new AppError(
      'You do not have permission to view this orchestration run.',
      403,
      'FORBIDDEN'
    );
  }

  return run;
};

/**
 * Retrieve the saved development plan for an authorized project.
 *
 * @param {import('mongoose').Document} project - Authorized Project document.
 * @returns {{ project: object, developmentPlan: object|null, planGeneratedAt: Date|null }}
 */
const getProjectPlan = (project) => {
  return {
    project: project.toJSON(),
    developmentPlan: project.developmentPlan || null,
    planGeneratedAt: project.planGeneratedAt || null,
  };
};

/**
 * Cancel an eligible pending or running orchestration run.
 * Aborts any in-flight Gemini request controller and marks the MongoDB record "cancelled".
 *
 * @param {object} params
 * @param {string} params.runId - MongoDB ObjectId of the AgentRun.
 * @param {object} params.user - Authenticated User document.
 * @returns {Promise<object>} Updated sanitized AgentRun document.
 */
const cancelRun = async ({ runId, user }) => {
  const run = await getRunById({ runId, user });

  if (run.status !== 'pending' && run.status !== 'running') {
    throw new AppError(
      `Cannot cancel a run that is already "${run.status}".`,
      400,
      'RUN_NOT_CANCELLABLE'
    );
  }

  const controller = activeRunControllers.get(run._id.toString());
  if (controller) {
    controller.abort();
    activeRunControllers.delete(run._id.toString());
  }

  const now = new Date();
  run.status = 'cancelled';
  run.cancelledAt = now;
  run.errorMessage = 'Run cancelled by user.';
  if (run.startedAt) {
    run.durationMs = now.getTime() - startedAtMs(run);
  }
  await run.save();

  emitRunLifecycleEvent(
    run,
    'agent:cancelled',
    'cancelled',
    'Orchestration run cancelled by user.'
  );

  return run.toJSON();
};

/**
 * Compute run duration safely during cancellation.
 *
 * @param {import('mongoose').Document} run - AgentRun document.
 * @returns {number} Epoch timestamp in milliseconds.
 */
const startedAtMs = (run) =>
  run.startedAt instanceof Date ? run.startedAt.getTime() : Date.now();

/**
 * Start a controlled Architect Agent run to generate or regenerate a system architecture.
 * Saves the validated architecture strictly as a new "draft" version so an already-approved
 * architecture is never overwritten without explicit user confirmation.
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project - Authorized Project document.
 * @param {object} params.user - Authenticated User document.
 * @param {string} [params.architectureNotes] - Optional architecture design guidance.
 * @param {boolean} [params.includeGeneratedFiles=true] - Whether to include existing generated file paths.
 * @returns {Promise<object>} Saved draft ArchitectureVersion, AgentRun telemetry, and latest summary.
 */
const startArchitectureRun = async ({
  project,
  user,
  architectureNotes = '',
  includeGeneratedFiles = true,
}) => {
  if (!project.specifications || typeof project.specifications !== 'object') {
    throw new AppError(
      'Approve project requirements before generating system architecture.',
      400,
      'SPECIFICATIONS_REQUIRED'
    );
  }

  if (!project.developmentPlan || typeof project.developmentPlan !== 'object') {
    throw new AppError(
      'Generate a development plan before running the Architect Agent.',
      400,
      'DEVELOPMENT_PLAN_REQUIRED'
    );
  }

  const architect = getReadyAgent('architect');

  return executeManagedAgentRun({
    project,
    user,
    agentName: architect.id,
    duplicateMessage: 'An Architect Agent run is already in progress for this project.',
    inputContext: {
      projectName: project.name,
      targetStack: project.targetStack,
      includeGeneratedFiles,
      architectureNotes: architectureNotes || null,
    },
    pendingMessage: 'Architecture generation started.',
    runningMessage: 'Architect Agent started execution.',
    completedMessage: 'Architecture generation completed successfully.',
    cancelledMessage: 'Architecture generation run was cancelled.',
    executeTask: async ({ runRecord, abortSignal, aiConfig }) => {
      emitRunLifecycleEvent(
        runRecord,
        'agent:progress',
        'analyzing_architecture',
        'Architecture analysis started: reading approved specifications and development plan.'
      );

      let existingFilesSummary = [];
      if (includeGeneratedFiles) {
        const latestFiles = await listLatestProjectFiles(project._id);
        existingFilesSummary = latestFiles.map((f) => ({
          filePath: f.filePath,
          language: f.language,
          purpose: f.purpose || '',
        }));
      }

      const mergedNotes = [architectureNotes, aiConfig.instructionSuffix]
        .filter(Boolean)
        .join('\n\n');

      const result = await architect.run({
        project,
        specifications: project.specifications,
        developmentPlan: project.developmentPlan,
        existingFilesSummary,
        architectureNotes: mergedNotes,
        model: aiConfig.model,
        temperature: aiConfig.temperature,
        abortSignal,
      });

      emitRunLifecycleEvent(
        runRecord,
        'agent:progress',
        'response_received',
        'Structured response received from Gemini.'
      );

      emitRunLifecycleEvent(
        runRecord,
        'agent:progress',
        'validation_completed',
        `Architecture validation completed (${result.architecture.components.length} components, ${result.architecture.relationships.length} relationships).`
      );

      const savedVersion = await createDraftArchitectureVersion({
        project,
        user,
        agentRunId: runRecord._id,
        architectureData: result.architecture,
      });

      if (!project.architectureApprovedAt) {
        project.currentStage = 'architecture_drafted';
        await project.save();
      }

      emitRunLifecycleEvent(
        runRecord,
        'agent:progress',
        'architecture_saved',
        `Architecture v${savedVersion.version} saved as draft in MongoDB.`
      );

      return {
        model: result.model,
        usageMetadata: result.usageMetadata,
        outputArtifact: {
          version: savedVersion.version,
          architectureTitle: result.architecture.architectureTitle,
          architectureStyle: result.architecture.architectureStyle,
          componentCount: result.architecture.components.length,
          relationshipCount: result.architecture.relationships.length,
          generationSummary: result.architecture.generationSummary,
        },
        payload: {
          architectureVersion: savedVersion,
          project: project.toJSON(),
        },
      };
    },
  });
};

/**
 * Start a Reviewer Agent orchestration run to audit generated project code.
 * Persists structured findings into ReviewResult without mutating any source files.
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project - Authorized Project document.
 * @param {object} params.user - Authenticated User document.
 * @param {string} [params.taskId] - Optional task ID context.
 * @param {string[]} [params.filePaths] - Optional file paths to review.
 * @param {string} [params.instructions] - Optional reviewer instructions.
 * @returns {Promise<object>} Saved ReviewResult, AgentRun telemetry, and review payload.
 */
const startReviewRun = async ({
  project,
  user,
  taskId = null,
  filePaths = [],
  instructions = '',
}) => {
  const reviewer = getReadyAgent('reviewer');
  const targetFiles = await qaWorkflowService.loadTargetProjectFilesForQa({
    projectId: project._id,
    filePaths,
  });

  return executeManagedAgentRun({
    project,
    user,
    agentName: reviewer.id,
    duplicateMessage: 'A Reviewer Agent run is already in progress for this project.',
    inputContext: {
      taskId: taskId || null,
      filePaths: targetFiles.map((f) => f.filePath),
      instructions: instructions || null,
    },
    pendingMessage: 'Code review run queued.',
    runningMessage: 'Reviewer Agent started code audit.',
    completedMessage: 'Code review completed cleanly.',
    cancelledMessage: 'Code review run was cancelled.',
    executeTask: async ({ runRecord, abortSignal, aiConfig }) => {
      emitRunLifecycleEvent(
        runRecord,
        'agent:progress',
        'analyzing_code',
        `Auditing ${targetFiles.length} generated file(s) with Gemini Reviewer Agent.`
      );

      const mergedInstructions = [instructions, aiConfig.instructionSuffix]
        .filter(Boolean)
        .join('\n\n');

      const result = await reviewer.run({
        project,
        targetFiles,
        taskId,
        instructions: mergedInstructions,
        model: aiConfig.model,
        temperature: aiConfig.temperature,
        abortSignal,
      });

      emitRunLifecycleEvent(
        runRecord,
        'agent:progress',
        'saving_results',
        `Validated ${result.review.findings.length} review finding(s); saving ReviewResult.`
      );

      const savedReview = await qaWorkflowService.saveReviewResult({
        project,
        user,
        agentRunId: runRecord._id,
        taskId: taskId || null,
        targetFiles,
        reviewData: result.review,
      });

      return {
        model: result.model,
        usageMetadata: result.usageMetadata,
        outputArtifact: {
          reviewId: savedReview._id,
          reviewStatus: savedReview.reviewStatus,
          findingCount: savedReview.findings.length,
        },
        payload: {
          reviewResult: savedReview,
        },
      };
    },
  });
};

/**
 * Start a Debugger Agent orchestration run to diagnose real errors or failures and propose fixes.
 * Never modifies GeneratedFile records automatically; proposed changes await user approval.
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project - Authorized Project document.
 * @param {object} params.user - Authenticated User document.
 * @param {string} params.errorMessage - Error message or bug description.
 * @param {string} [params.stackTrace] - Optional stack trace or container stderr.
 * @param {string[]} [params.filePaths] - Optional relevant file paths.
 * @param {string} [params.reviewId] - Optional ReviewResult ID belonging to this project.
 * @param {string} [params.testResultId] - Optional failing TestResult ID belonging to this project.
 * @param {string} [params.instructions] - Optional extra debugging guidance.
 * @returns {Promise<object>} Diagnosis, proposed file patches, and AgentRun telemetry.
 */
const startDebuggingRun = async ({
  project,
  user,
  errorMessage,
  stackTrace = '',
  filePaths = [],
  reviewId,
  testResultId,
  instructions = '',
}) => {
  const dbg = getReadyAgent('debugger');
  const targetFiles = await qaWorkflowService.loadTargetProjectFilesForQa({
    projectId: project._id,
    filePaths,
  });

  // Verify optional linked review/test records belong to this same project (prevent IDOR).
  const [reviewContext, testFailureContext] = await Promise.all([
    reviewId
      ? ReviewResult.findOne({ _id: reviewId, project: project._id }).lean()
      : Promise.resolve(null),
    testResultId
      ? TestResult.findOne({ _id: testResultId, project: project._id }).lean()
      : Promise.resolve(null),
  ]);

  if (reviewId && !reviewContext) {
    throw new AppError('Referenced review result was not found for this project.', 404, 'REVIEW_NOT_FOUND');
  }
  if (testResultId && !testFailureContext) {
    throw new AppError('Referenced test result was not found for this project.', 404, 'TEST_RESULT_NOT_FOUND');
  }

  return executeManagedAgentRun({
    project,
    user,
    agentName: dbg.id,
    duplicateMessage: 'A Debugger Agent run is already in progress for this project.',
    inputContext: {
      errorMessage,
      filePaths: targetFiles.map((f) => f.filePath),
      reviewId: reviewId || null,
      testResultId: testResultId || null,
    },
    pendingMessage: 'Debugger analysis run queued.',
    runningMessage: 'Debugger Agent started root-cause analysis.',
    completedMessage: 'Debugger Agent produced diagnosis and proposed fixes for review.',
    cancelledMessage: 'Debugger run was cancelled.',
    executeTask: async ({ runRecord, abortSignal, aiConfig }) => {
      emitRunLifecycleEvent(
        runRecord,
        'agent:progress',
        'analyzing_failure',
        'Inspecting error trace, context, and source files with Gemini Debugger Agent.'
      );

      const mergedInstructions = [instructions, aiConfig.instructionSuffix]
        .filter(Boolean)
        .join('\n\n');

      const result = await dbg.run({
        project,
        errorMessage,
        stackTrace,
        targetFiles,
        reviewContext,
        testFailureContext,
        instructions: mergedInstructions,
        model: aiConfig.model,
        temperature: aiConfig.temperature,
        abortSignal,
      });

      return {
        model: result.model,
        usageMetadata: result.usageMetadata,
        outputArtifact: result.diagnosis,
        payload: {
          diagnosis: result.diagnosis,
          existingFiles: targetFiles.map((f) => ({
            filePath: f.filePath,
            version: f.version,
            content: f.content,
            language: f.language,
          })),
        },
      };
    },
  });
};

/**
 * Start a Testing Agent orchestration run to generate runnable test suites without executing them.
 * Execution strictly requires a separate explicit user confirmation inside the Docker sandbox.
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project - Authorized Project document.
 * @param {object} params.user - Authenticated User document.
 * @param {string} [params.taskId] - Optional task ID context.
 * @param {string[]} [params.filePaths] - Optional source file paths under test.
 * @param {string} [params.instructions] - Optional testing focus instructions.
 * @returns {Promise<object>} Created TestResult ("generated_not_executed"), new test files, and proposals.
 */
const startTestGenerationRun = async ({
  project,
  user,
  taskId = null,
  filePaths = [],
  instructions = '',
}) => {
  const testing = getReadyAgent('testing');
  const targetFiles = await qaWorkflowService.loadTargetProjectFilesForQa({
    projectId: project._id,
    filePaths,
  });

  const existingFiles = await listLatestProjectFiles(project._id);
  const existingTestPaths = existingFiles
    .filter((f) => /\.(test|spec)\.(js|mjs|cjs|ts|tsx)$/i.test(f.filePath))
    .map((f) => f.filePath);

  return executeManagedAgentRun({
    project,
    user,
    agentName: testing.id,
    duplicateMessage: 'A Testing Agent generation run is already in progress for this project.',
    inputContext: {
      taskId: taskId || null,
      filePaths: targetFiles.map((f) => f.filePath),
      instructions: instructions || null,
    },
    pendingMessage: 'Test suite generation run queued.',
    runningMessage: 'Testing Agent started test generation.',
    completedMessage: 'Test suite generated and saved as pending execution.',
    cancelledMessage: 'Testing Agent run was cancelled.',
    executeTask: async ({ runRecord, abortSignal, aiConfig }) => {
      emitRunLifecycleEvent(
        runRecord,
        'agent:progress',
        'generating_tests',
        'Generating test suites via Gemini and validating test structure with Zod.'
      );

      const mergedInstructions = [instructions, aiConfig.instructionSuffix]
        .filter(Boolean)
        .join('\n\n');

      const result = await testing.run({
        project,
        targetFiles,
        existingTestPaths,
        taskId,
        instructions: mergedInstructions,
        model: aiConfig.model,
        temperature: aiConfig.temperature,
        abortSignal,
      });

      emitRunLifecycleEvent(
        runRecord,
        'agent:progress',
        'saving_tests',
        `Saving ${result.testSuite.tests.length} unexecuted test case(s) to MongoDB.`
      );

      const persisted = await qaWorkflowService.saveGeneratedTestSuite({
        project,
        user,
        agentRunId: runRecord._id,
        taskId: taskId || null,
        testingData: result.testSuite,
      });

      return {
        model: result.model,
        usageMetadata: result.usageMetadata,
        outputArtifact: {
          testResultId: persisted.testResult._id,
          framework: persisted.testResult.framework,
          generatedCount: persisted.testResult.summary.generatedCount,
          testFiles: persisted.testResult.testFiles,
        },
        payload: {
          testResult: persisted.testResult,
          savedTestFiles: persisted.savedTestFiles,
          proposedTestUpdates: persisted.proposedTestUpdates,
        },
      };
    },
  });
};

module.exports = {
  PIPELINE_AGENTS,
  AGENT_REGISTRY,
  getPipelineBlueprint,
  getReadyAgent,
  startPlanningRun,
  startArchitectureRun,
  startDeveloperRun,
  startFileRegenerationRun,
  startReviewRun,
  startDebuggingRun,
  startTestGenerationRun,
  listProjectRuns,
  getRunById,
  getProjectPlan,
  cancelRun,
};
