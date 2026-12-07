/**
 * Testing Agent (Stage 8)
 * Analyzes requirements, development tasks, acceptance criteria, and generated source code
 * to produce genuine, runnable test suites (using Node's built-in node:test + node:assert/strict
 * so no unnecessary test packages are needed) ready for explicit Docker sandbox execution.
 */
const aiProviderService = require('../aiProvider.service');
const AppError = require('../../../utils/AppError');
const { assertSafeWorkspacePath } = require('../../../utils/pathSecurity');
const {
  TEST_CATEGORIES,
  testingGenOutputSchema,
} = require('../../../validators/qaAgents.validator');

const MAX_PROMPT_CHARS = 44000;

/**
 * Bound test-generation prompts safely inside Gemini validator constraints.
 *
 * @param {string} promptText - Full assembled prompt.
 * @returns {string} Truncated-safe prompt.
 */
const enforcePromptBudget = (promptText) => {
  if (promptText.length <= MAX_PROMPT_CHARS) {
    return promptText;
  }
  return `${promptText.slice(0, MAX_PROMPT_CHARS)}\n\n[Prompt trimmed cleanly to token budget.]`;
};

/**
 * Build the strict system instruction defining the Testing Agent JSON contract.
 *
 * @returns {string} System instruction string passed to Gemini.
 */
const buildSystemInstruction = () => {
  return [
    'You are the Testing Agent for NeuralForge AI, an expert QA and automated verification engineer.',
    'Generate thorough, realistic, directly runnable tests tailored to the provided source files and task criteria.',
    'Framework & Sandbox Rules:',
    '- Use Node.js built-in "node:test" and "node:assert/strict" (do NOT invent external test frameworks).',
    '- Name test files safely under tests/ ending with .test.js or .test.mjs (e.g., "tests/snippet.test.js").',
    '- Never import or read host files outside the project, never execute shell commands, and never access network resources.',
    `- Allowed test categories: ${TEST_CATEGORIES.join(', ')}.`,
    '',
    'Return ONLY valid JSON matching these exact top-level keys (no markdown fences):',
    '- generationSummary: string',
    '- framework: string (e.g., "node:test")',
    '- testFiles: Array<{ filePath, fileName, language, content, purpose, dependencies, relatedTaskId }>',
    '- tests: Array<{ testName, description, relatedTaskId, testFilePath, category, expectedBehavior }>',
    '- recommendedRunNotes: string[]',
  ].join('\n');
};

/**
 * Build focused Testing Agent user prompt combining specs, target tasks,
 * source code under test, and existing test file paths.
 *
 * @param {object} params
 * @param {object} params.project - Project document.
 * @param {Array<object>} params.targetFiles - Generated source files to test.
 * @param {string[]} [params.existingTestPaths] - Existing test paths in GeneratedFile.
 * @param {string|null} [params.taskId] - Optional task ID from developmentPlan.
 * @param {string} [params.instructions] - Optional user testing focus.
 * @returns {string} Formatted user prompt.
 */
const buildUserPrompt = ({
  project,
  targetFiles,
  existingTestPaths = [],
  taskId = null,
  instructions = '',
}) => {
  const stack = project.targetStack || {};
  const sections = [
    `Project: ${project.name}`,
    `Target Stack: Frontend=${stack.frontend || 'Next.js'}, Backend=${stack.backend || 'Express.js'}, Database=${stack.database || 'MongoDB'}`,
  ];

  if (project.specifications) {
    sections.push(
      '',
      'Approved Requirements Highlights:',
      JSON.stringify(
        {
          projectOverview: project.specifications.projectOverview,
          functionalRequirements: (project.specifications.functionalRequirements || []).slice(0, 8),
          securityConsiderations: project.specifications.securityConsiderations || [],
        },
        null,
        2
      )
    );
  }

  if (taskId && Array.isArray(project.developmentPlan?.developmentPhases)) {
    for (const phase of project.developmentPlan.developmentPhases) {
      const match = (phase.tasks || []).find((t) => t.taskId === taskId);
      if (match) {
        sections.push('', 'Target Development Task:', JSON.stringify(match, null, 2));
        break;
      }
    }
  }

  sections.push(
    '',
    'Existing Test Files in Project:',
    existingTestPaths.length > 0 ? existingTestPaths.join('\n') : '(none yet)',
    '',
    'Generated Source Files Under Test:',
    JSON.stringify(
      targetFiles.map((file) => ({
        filePath: file.filePath,
        language: file.language,
        purpose: file.purpose || '',
        content:
          file.content.length > 4200
            ? `${file.content.slice(0, 4200)}\n/* ... truncated for prompt focus ... */`
            : file.content,
      })),
      null,
      2
    )
  );

  if (instructions && instructions.trim()) {
    sections.push('', `Testing Focus Instructions:\n${instructions.trim()}`);
  }

  return enforcePromptBudget(sections.join('\n'));
};

/**
 * Execute the Testing Agent via Gemini to generate runnable test files & structured test metadata.
 * Note: Does NOT execute tests; execution requires explicit user approval in Docker sandbox.
 *
 * @param {object} params
 * @param {object} params.project - Authorized Project document.
 * @param {Array<object>} params.targetFiles - Generated source files under test.
 * @param {string[]} [params.existingTestPaths] - Existing test file paths.
 * @param {string|null} [params.taskId] - Optional task ID context.
 * @param {string} [params.instructions] - Optional test instructions.
 * @param {AbortSignal} [params.abortSignal] - Cancellation signal.
 * @returns {Promise<{ testSuite: object, model: string, usageMetadata: object|null }>}
 */
const run = async ({
  project,
  targetFiles,
  existingTestPaths = [],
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
      'Generate project code files first before running the Testing Agent.',
      400,
      'GENERATED_FILES_REQUIRED'
    );
  }

  const systemInstruction = buildSystemInstruction();
  const prompt = buildUserPrompt({
    project,
    targetFiles,
    existingTestPaths,
    taskId,
    instructions,
  });

  const result = await aiProviderService.generateStructured({
    provider,
    apiKey,
    prompt,
    systemInstruction,
    schema: testingGenOutputSchema,
    ...(model ? { model } : {}),
    temperature: temperature ?? 0.2,
    maxOutputTokens: 16384,
    timeoutMs: 90000,
    abortSignal,
  });

  const normalizedTestFiles = result.data.testFiles.map((file) => {
    const safe = assertSafeWorkspacePath(file.filePath);
    return {
      ...file,
      filePath: safe.normalizedPath,
      fileName: file.fileName || safe.fileName,
    };
  });

  return {
    testSuite: {
      ...result.data,
      testFiles: normalizedTestFiles,
    },
    provider: result.provider,
    model: result.model,
    usageMetadata: result.usage,
  };
};

module.exports = {
  id: 'testing',
  name: 'Testing Agent',
  stage: 8,
  role: 'Generates test suites and verifies generated applications in isolated sandboxes.',
  inputs: ['targetFiles', 'specifications', 'developmentPlan', 'existingTestPaths'],
  outputs: ['testSuite'],
  status: 'ready',
  buildSystemInstruction,
  buildUserPrompt,
  run,
};
