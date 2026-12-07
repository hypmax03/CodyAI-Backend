/**
 * Developer Agent (Stage 5)
 * Generates production-structured source files for a selected task from the project's
 * development plan, or proposes targeted revisions to an existing generated file via Gemini.
 * Security Note: Generated code is validated with Zod and stored only in MongoDB;
 * it is never written blindly to disk or executed on the host server.
 */
const aiProviderService = require('../aiProvider.service');
const AppError = require('../../../utils/AppError');
const { assertSafeWorkspacePath } = require('../../../utils/pathSecurity');
const {
  developerGenerateOutputSchema,
  developerRegenerateOutputSchema,
} = require('../../../validators/developer.validator');

const MAX_PROMPT_CHARS = 44000;

/**
 * Locate a specific task and its parent phase + dependency task summaries inside a DevelopmentPlan.
 *
 * @param {object} developmentPlan - Saved plan from Project.developmentPlan.
 * @param {string} taskId - Target task identifier (e.g., "TASK-1.1").
 * @returns {{ phase: object, task: object, dependencyTasks: Array<object> }}
 */
const findTaskInDevelopmentPlan = (developmentPlan, taskId) => {
  if (!developmentPlan || !Array.isArray(developmentPlan.developmentPhases)) {
    throw new AppError(
      'Generate a development plan before running the Developer Agent.',
      400,
      'DEVELOPMENT_PLAN_REQUIRED'
    );
  }

  const allTasksById = new Map();
  let matchedPhase = null;
  let matchedTask = null;

  for (const phase of developmentPlan.developmentPhases) {
    if (!Array.isArray(phase.tasks)) continue;
    for (const task of phase.tasks) {
      allTasksById.set(task.taskId, {
        taskId: task.taskId,
        title: task.title,
        description: task.description,
        phaseName: phase.phaseName,
      });
      if (task.taskId === taskId) {
        matchedPhase = phase;
        matchedTask = task;
      }
    }
  }

  if (!matchedTask || !matchedPhase) {
    throw new AppError(
      `Task "${taskId}" was not found in the project's development plan.`,
      404,
      'PLAN_TASK_NOT_FOUND'
    );
  }

  const dependencyTasks = Array.isArray(matchedTask.dependencies)
    ? matchedTask.dependencies
        .map((depId) => allTasksById.get(depId))
        .filter(Boolean)
    : [];

  return {
    phase: {
      phaseId: matchedPhase.phaseId,
      phaseName: matchedPhase.phaseName,
      goal: matchedPhase.goal,
    },
    task: matchedTask,
    dependencyTasks,
  };
};

/**
 * Extract only high-signal requirement fields so Gemini receives focused context
 * without bloating token consumption.
 *
 * @param {object} specifications - Approved Project.specifications document.
 * @returns {object} Compact specifications summary.
 */
const buildFocusedRequirementsSummary = (specifications) => ({
  projectOverview: specifications.projectOverview || '',
  coreFeatures: Array.isArray(specifications.coreFeatures)
    ? specifications.coreFeatures.slice(0, 10)
    : [],
  functionalRequirements: Array.isArray(specifications.functionalRequirements)
    ? specifications.functionalRequirements.slice(0, 12)
    : [],
  recommendedTechStack: specifications.recommendedTechStack || {},
  authenticationRequirements: specifications.authenticationRequirements || [],
  securityConsiderations: specifications.securityConsiderations || [],
});

/**
 * Keep assembled prompts safely inside ai.validator.js's 50,000-character limit.
 *
 * @param {string} promptText - Assembled user prompt string.
 * @returns {string} Bounded prompt string.
 */
const enforcePromptBudget = (promptText) => {
  if (promptText.length <= MAX_PROMPT_CHARS) {
    return promptText;
  }
  return `${promptText.slice(0, MAX_PROMPT_CHARS)}\n\n[Context trimmed to fit token budget.]`;
};

/**
 * Build the strict system instruction for task-based code generation.
 *
 * @returns {string} System prompt instructing Gemini on code style, path rules, and JSON contract.
 */
const buildGenerateSystemInstruction = () => {
  return [
    'You are the Developer Agent for NeuralForge AI, a senior full-stack software engineer.',
    'Generate clean, modular, beginner-friendly, production-structured code ONLY for the selected task.',
    'Code Rules:',
    '- Follow the project target stack and existing folder conventions.',
    '- Use simple, readable async/await code, shallow nesting, and descriptive names.',
    '- Include clear explanatory comments/docstrings on every function, component, hook, controller, and helper.',
    '- Reuse existing files when present; avoid creating duplicate files or unnecessary abstractions.',
    '- Use safe relative file paths only (never use "..", leading "/", Windows drive letters, ".git/", "node_modules/", or ".env").',
    '- Never include shell execution backdoors, eval(), or hardcoded secret keys.',
    '',
    'Return ONLY valid JSON matching these exact top-level keys (no markdown fences, no commentary):',
    '- generationSummary: string',
    '- files: Array<{',
    '    filePath: string,',
    '    fileName: string,',
    '    language: string (e.g., "typescript", "javascript", "json", "css"),',
    '    content: string (complete working file source code),',
    '    purpose: string,',
    '    dependencies: string[],',
    '    relatedTaskId: string',
    '  }>',
    '- filesCreated: string[]',
    '- filesUpdated: string[]',
    '- implementationDecisions: string[]',
    '- requiredDependencies: string[]',
    '- potentialIssues: string[]',
    '- verificationSteps: string[]',
  ].join('\n');
};

/**
 * Build a focused user prompt for generating code for a single development task.
 *
 * @param {object} params
 * @param {object} params.project - Project document.
 * @param {object} params.specifications - Approved project specifications.
 * @param {object} params.phase - Parent development phase metadata.
 * @param {object} params.task - Target task object from the plan.
 * @param {Array<object>} params.dependencyTasks - Upstream tasks this task depends on.
 * @param {string[]} params.existingFilePaths - Paths of all previously generated files.
 * @param {Array<object>} params.contextFiles - Focused code snippets of relevant existing files.
 * @param {string} [params.instructions] - Optional extra instructions from the developer.
 * @returns {string} Focused prompt text passed to Gemini.
 */
const buildGenerateUserPrompt = ({
  project,
  specifications,
  phase,
  task,
  dependencyTasks,
  existingFilePaths,
  contextFiles,
  instructions,
}) => {
  const stack = project.targetStack || {};
  const sections = [
    `Project: ${project.name}`,
    `Description: ${project.description}`,
    `Target Stack: Frontend=${stack.frontend || 'Next.js'}, Backend=${stack.backend || 'Express.js'}, Database=${stack.database || 'MongoDB'}`,
    '',
    'Selected Phase & Task:',
    JSON.stringify({ phase, task, dependencyTasks }, null, 2),
    '',
    'Focused Approved Requirements:',
    JSON.stringify(buildFocusedRequirementsSummary(specifications), null, 2),
    '',
    'Existing Generated File Paths in Workspace:',
    existingFilePaths.length > 0 ? existingFilePaths.join('\n') : '(none yet)',
  ];

  if (contextFiles.length > 0) {
    sections.push(
      '',
      'Relevant Existing File Snippets:',
      JSON.stringify(contextFiles, null, 2)
    );
  }

  if (instructions && instructions.trim()) {
    sections.push('', `Developer Instructions:\n${instructions.trim()}`);
  }

  return enforcePromptBudget(sections.join('\n'));
};

/**
 * Build the strict system instruction for regenerating/modifying an existing generated file.
 *
 * @returns {string} System instruction passed to Gemini.
 */
const buildRegenerateSystemInstruction = () => {
  return [
    'You are the Developer Agent for NeuralForge AI.',
    'Revise an existing source file strictly according to the developer modification request.',
    'Rules:',
    '- Preserve working existing behavior and style unless the request asks to change it.',
    '- Write simple, readable, beginner-friendly code with clear comments on modified or new functions.',
    '- Keep the exact same filePath.',
    '- Return ONLY valid JSON matching these exact top-level keys (no markdown fences):',
    '  filePath, fileName, language, content, purpose, dependencies, changeSummary, implementationDecisions, potentialIssues, verificationSteps',
  ].join('\n');
};

/**
 * Build the focused prompt for AI file regeneration.
 *
 * @param {object} params
 * @param {object} params.project - Authorized Project document.
 * @param {object|null} params.specifications - Approved requirements if available.
 * @param {object|null} params.task - Related task object from developmentPlan if available.
 * @param {object} params.existingFile - Latest persisted GeneratedFile document.
 * @param {string} params.currentContent - Active file content (including unsaved editor edits).
 * @param {string} params.modificationRequest - User prompt describing requested improvements.
 * @returns {string} Focused prompt string.
 */
const buildRegenerateUserPrompt = ({
  project,
  specifications,
  task,
  existingFile,
  currentContent,
  modificationRequest,
}) => {
  const stack = project.targetStack || {};
  const sections = [
    `Project: ${project.name}`,
    `Target Stack: Frontend=${stack.frontend || 'Next.js'}, Backend=${stack.backend || 'Express.js'}, Database=${stack.database || 'MongoDB'}`,
    `Target File Path: ${existingFile.filePath}`,
    `Language: ${existingFile.language}`,
    `Current File Purpose: ${existingFile.purpose || 'Not specified'}`,
  ];

  if (task) {
    sections.push('', 'Related Task & Acceptance Criteria:', JSON.stringify(task, null, 2));
  }

  if (specifications) {
    sections.push(
      '',
      'Focused Project Requirements:',
      JSON.stringify(
        {
          projectOverview: specifications.projectOverview,
          securityConsiderations: specifications.securityConsiderations,
        },
        null,
        2
      )
    );
  }

  sections.push(
    '',
    `Modification Request:\n${modificationRequest.trim()}`,
    '',
    'Current File Content:',
    currentContent
  );

  return enforcePromptBudget(sections.join('\n'));
};

/**
 * Execute Developer Agent task code generation via Gemini and validate output with Zod.
 *
 * @param {object} params
 * @param {object} params.project - Authorized Project document.
 * @param {object} params.specifications - Approved requirement analysis.
 * @param {object} params.developmentPlan - Saved development plan.
 * @param {string} params.taskId - Target task ID from developmentPlan.
 * @param {string} [params.instructions] - Optional developer instructions.
 * @param {string[]} [params.existingFilePaths] - Inventory of existing generated file paths.
 * @param {Array<object>} [params.contextFiles] - Snippets of relevant existing files.
 * @param {AbortSignal} [params.abortSignal] - Cancellation signal from orchestrator.
 * @returns {Promise<{ output: object, taskContext: object, model: string, usageMetadata: object|null }>}
 */
const run = async ({
  project,
  specifications,
  developmentPlan,
  taskId,
  instructions = '',
  existingFilePaths = [],
  contextFiles = [],
  provider,
  model,
  temperature,
  apiKey,
  abortSignal,
}) => {
  if (!specifications || typeof specifications !== 'object') {
    throw new AppError(
      'Approve project requirements before generating code.',
      400,
      'SPECIFICATIONS_REQUIRED'
    );
  }

  const taskContext = findTaskInDevelopmentPlan(developmentPlan, taskId);
  const systemInstruction = buildGenerateSystemInstruction();
  const prompt = buildGenerateUserPrompt({
    project,
    specifications,
    phase: taskContext.phase,
    task: taskContext.task,
    dependencyTasks: taskContext.dependencyTasks,
    existingFilePaths,
    contextFiles,
    instructions,
  });

  const result = await aiProviderService.generateStructured({
    provider,
    apiKey,
    prompt,
    systemInstruction,
    schema: developerGenerateOutputSchema,
    ...(model ? { model } : {}),
    temperature: temperature ?? 0.2,
    maxOutputTokens: 16384,
    timeoutMs: 90000,
    abortSignal,
  });

  // Normalize every generated path one more time so saved files always match taskId & safe path rules.
  const normalizedFiles = result.data.files.map((file) => {
    const safePath = assertSafeWorkspacePath(file.filePath);
    return {
      ...file,
      filePath: safePath.normalizedPath,
      fileName: file.fileName || safePath.fileName,
      relatedTaskId: file.relatedTaskId || taskContext.task.taskId,
    };
  });

  return {
    output: {
      ...result.data,
      files: normalizedFiles,
    },
    taskContext,
    provider: result.provider,
    model: result.model,
    usageMetadata: result.usage,
  };
};

/**
 * Execute Developer Agent regeneration for an existing generated file.
 * Produces a proposed revised version without automatically overwriting MongoDB history.
 *
 * @param {object} params
 * @param {object} params.project - Authorized Project document.
 * @param {object|null} params.specifications - Approved project specifications.
 * @param {object|null} params.developmentPlan - Saved development plan.
 * @param {object} params.existingFile - Latest persisted GeneratedFile document.
 * @param {string} params.currentContent - Current content (latest saved or unsaved editor text).
 * @param {string} params.modificationRequest - User instruction for modifying the file.
 * @param {string} [params.taskId] - Optional task ID for additional acceptance criteria context.
 * @param {AbortSignal} [params.abortSignal] - Cancellation signal from orchestrator.
 * @returns {Promise<{ proposal: object, model: string, usageMetadata: object|null }>}
 */
const regenerateFile = async ({
  project,
  specifications,
  developmentPlan,
  existingFile,
  currentContent,
  modificationRequest,
  taskId,
  provider,
  model,
  temperature,
  apiKey,
  abortSignal,
}) => {
  const effectiveTaskId = taskId || existingFile.taskId || null;
  let relatedTask = null;

  if (effectiveTaskId && developmentPlan?.developmentPhases) {
    try {
      relatedTask = findTaskInDevelopmentPlan(developmentPlan, effectiveTaskId).task;
    } catch {
      relatedTask = null;
    }
  }

  const systemInstruction = buildRegenerateSystemInstruction();
  const prompt = buildRegenerateUserPrompt({
    project,
    specifications,
    task: relatedTask,
    existingFile,
    currentContent,
    modificationRequest,
  });

  const result = await aiProviderService.generateStructured({
    provider,
    apiKey,
    prompt,
    systemInstruction,
    schema: developerRegenerateOutputSchema,
    ...(model ? { model } : {}),
    temperature: temperature ?? 0.2,
    maxOutputTokens: 16384,
    timeoutMs: 90000,
    abortSignal,
  });

  // Security guard: regeneration is strictly scoped to the target filePath requested by the user.
  const lockedPath = assertSafeWorkspacePath(existingFile.filePath);

  return {
    proposal: {
      ...result.data,
      filePath: lockedPath.normalizedPath,
      fileName: existingFile.fileName || lockedPath.fileName,
    },
    provider: result.provider,
    model: result.model,
    usageMetadata: result.usage,
  };
};

module.exports = {
  id: 'developer',
  name: 'Developer Agent',
  stage: 5,
  role: 'Generates production-structured frontend and backend source code artifacts.',
  inputs: ['project', 'specifications', 'developmentPlan', 'taskId'],
  outputs: ['generatedFiles'],
  status: 'ready',
  findTaskInDevelopmentPlan,
  buildGenerateSystemInstruction,
  buildGenerateUserPrompt,
  buildRegenerateSystemInstruction,
  buildRegenerateUserPrompt,
  run,
  regenerateFile,
};
