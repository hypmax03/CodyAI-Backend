/**
 * Reviewer Agent (Stage 6)
 * Audits generated project code against approved requirements, task acceptance criteria,
 * architecture boundaries, security rules, validation, and maintainability via Gemini + Zod.
 */
const aiProviderService = require('../aiProvider.service');
const AppError = require('../../../utils/AppError');
const { reviewerOutputSchema } = require('../../../validators/qaAgents.validator');

const MAX_PROMPT_CHARS = 44000;

/**
 * Find matching task context in Project.developmentPlan when a taskId is supplied
 * or inferred from target generated files.
 *
 * @param {object|null} developmentPlan - Saved Project.developmentPlan.
 * @param {string|null} taskId - Optional task ID.
 * @returns {object|null} Task object or null if unavailable.
 */
const findOptionalTaskContext = (developmentPlan, taskId) => {
  if (!taskId || !Array.isArray(developmentPlan?.developmentPhases)) {
    return null;
  }

  for (const phase of developmentPlan.developmentPhases) {
    for (const task of phase.tasks || []) {
      if (task.taskId === taskId) {
        return {
          phaseName: phase.phaseName,
          taskId: task.taskId,
          title: task.title,
          description: task.description,
          acceptanceCriteria: task.acceptanceCriteria || [],
        };
      }
    }
  }
  return null;
};

/**
 * Keep assembled review prompts safely below ai.validator.js limits.
 *
 * @param {string} promptText - Full assembled prompt.
 * @returns {string} Truncated-safe prompt string.
 */
const enforcePromptBudget = (promptText) => {
  if (promptText.length <= MAX_PROMPT_CHARS) {
    return promptText;
  }
  return `${promptText.slice(0, MAX_PROMPT_CHARS)}\n\n[Prompt trimmed cleanly to token budget.]`;
};

/**
 * Build the strict system instruction defining the Reviewer Agent JSON contract.
 *
 * @returns {string} System prompt instructing Gemini on audit scope and JSON schema.
 */
const buildSystemInstruction = () => {
  return [
    'You are the Reviewer Agent for NeuralForge AI, a senior application security and code-quality auditor.',
    'Review the supplied source files carefully for: syntax/structural issues, logic bugs, security flaws,',
    'missing Zod/input validation, error handling, performance, duplication, readability, and acceptance criteria compliance.',
    'Honesty Rules:',
    '- Present findings strictly as AI code-review observations (not verified runtime test execution).',
    '- Only cite file paths actually provided in the prompt.',
    '- Provide constructive, specific suggested fixes.',
    '',
    'Return ONLY valid JSON matching these exact top-level keys (no markdown fences):',
    '- reviewSummary: string',
    '- reviewStatus: "passed" | "changes_requested" | "critical_issues"',
    '- findings: Array<{',
    '    findingId: string (e.g., "REV-001"),',
    '    severity: "critical" | "high" | "medium" | "low" | "informational",',
    '    category: string (e.g., "Security", "Validation", "Error Handling", "Code Quality"),',
    '    filePath: string,',
    '    location: string (line range or function name),',
    '    description: string,',
    '    whyItMatters: string,',
    '    suggestedFix: string,',
    '    confidenceLevel: "high" | "medium" | "low"',
    '  }>',
    '- positiveObservations: string[]',
    '- failedAcceptanceCriteria: string[]',
    '- recommendedNextActions: string[]',
  ].join('\n');
};

/**
 * Build the focused review user prompt combining requirements, architecture summary,
 * optional task criteria, and generated source files.
 *
 * @param {object} params
 * @param {object} params.project - Project document.
 * @param {object|null} params.specifications - Approved Project.specifications.
 * @param {object|null} params.developmentPlan - Project.developmentPlan.
 * @param {object|null} params.architecture - Optional approved Project.architecture.
 * @param {Array<object>} params.targetFiles - GeneratedFile objects selected for review.
 * @param {string|null} [params.taskId] - Optional task ID context.
 * @param {string} [params.instructions] - Optional focus instructions.
 * @returns {string} Focused prompt string.
 */
const buildUserPrompt = ({
  project,
  specifications,
  developmentPlan,
  architecture,
  targetFiles,
  taskId = null,
  instructions = '',
}) => {
  const stack = project.targetStack || {};
  const effectiveTaskId = taskId || targetFiles.find((f) => f.taskId)?.taskId || null;
  const taskContext = findOptionalTaskContext(developmentPlan, effectiveTaskId);

  const sections = [
    `Project: ${project.name}`,
    `Target Stack: Frontend=${stack.frontend || 'Next.js'}, Backend=${stack.backend || 'Express.js'}, Database=${stack.database || 'MongoDB'}`,
  ];

  if (specifications) {
    sections.push(
      '',
      'Approved Requirements Highlights:',
      JSON.stringify(
        {
          projectOverview: specifications.projectOverview,
          functionalRequirements: (specifications.functionalRequirements || []).slice(0, 10),
          securityConsiderations: specifications.securityConsiderations || [],
        },
        null,
        2
      )
    );
  }

  if (taskContext) {
    sections.push('', 'Related Task & Acceptance Criteria:', JSON.stringify(taskContext, null, 2));
  }

  if (architecture) {
    sections.push(
      '',
      'Architecture Summary:',
      JSON.stringify(
        {
          architectureTitle: architecture.architectureTitle,
          architectureStyle: architecture.architectureStyle,
          securityConsiderations: architecture.securityConsiderations || [],
        },
        null,
        2
      )
    );
  }

  sections.push(
    '',
    'Generated Source Files to Review:',
    JSON.stringify(
      targetFiles.map((file) => ({
        filePath: file.filePath,
        version: file.version,
        language: file.language,
        purpose: file.purpose || '',
        content:
          file.content.length > 4500
            ? `${file.content.slice(0, 4500)}\n/* ... truncated for focused review ... */`
            : file.content,
      })),
      null,
      2
    )
  );

  if (instructions && instructions.trim()) {
    sections.push('', `Review Focus Instructions:\n${instructions.trim()}`);
  }

  return enforcePromptBudget(sections.join('\n'));
};

/**
 * Execute the Reviewer Agent via Gemini and validate findings with Zod.
 *
 * @param {object} params
 * @param {object} params.project - Authorized Project document.
 * @param {Array<object>} params.targetFiles - GeneratedFile records to audit.
 * @param {string|null} [params.taskId] - Optional task ID filter.
 * @param {string} [params.instructions] - Optional reviewer notes.
 * @param {AbortSignal} [params.abortSignal] - Cancellation signal from orchestrator.
 * @returns {Promise<{ review: object, model: string, usageMetadata: object|null }>}
 */
const run = async ({
  project,
  targetFiles,
  taskId = null,
  instructions = '',
  provider,
  model,
  temperature,
  apiKey,
  abortSignal,
}) => {
  if (!Array.isArray(targetFiles) || targetFiles.length === 0) {
    throw new AppError(
      'At least one generated file is required before running code review.',
      400,
      'GENERATED_FILES_REQUIRED'
    );
  }

  const systemInstruction = buildSystemInstruction();
  const prompt = buildUserPrompt({
    project,
    specifications: project.specifications || null,
    developmentPlan: project.developmentPlan || null,
    architecture: project.architecture || null,
    targetFiles,
    taskId,
    instructions,
  });

  const result = await aiProviderService.generateStructured({
    provider,
    apiKey,
    prompt,
    systemInstruction,
    schema: reviewerOutputSchema,
    ...(model ? { model } : {}),
    temperature: temperature ?? 0.2,
    maxOutputTokens: 12288,
    timeoutMs: 90000,
    abortSignal,
  });

  return {
    review: result.data,
    provider: result.provider,
    model: result.model,
    usageMetadata: result.usage,
  };
};

module.exports = {
  id: 'reviewer',
  name: 'Reviewer Agent',
  stage: 6,
  role: 'Audits generated code for security, validation, and architectural consistency.',
  inputs: ['targetFiles', 'specifications', 'developmentPlan', 'architecture'],
  outputs: ['reviewResult'],
  status: 'ready',
  buildSystemInstruction,
  buildUserPrompt,
  run,
};
