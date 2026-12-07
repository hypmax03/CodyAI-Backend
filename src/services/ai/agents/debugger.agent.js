/**
 * Debugger Agent (Stage 7)
 * Diagnoses real errors, stack traces, test failures, or review findings using Gemini,
 * explains root causes in simple English, and returns proposed code patches (never modifying
 * existing files without explicit user review and approval).
 */
const aiProviderService = require('../aiProvider.service');
const AppError = require('../../../utils/AppError');
const { assertSafeWorkspacePath } = require('../../../utils/pathSecurity');
const { debuggerOutputSchema } = require('../../../validators/qaAgents.validator');

const MAX_PROMPT_CHARS = 44000;

/**
 * Bound debugging prompts cleanly inside Gemini validator limits.
 *
 * @param {string} promptText - Assembled user prompt.
 * @returns {string} Safe bounded prompt.
 */
const enforcePromptBudget = (promptText) => {
  if (promptText.length <= MAX_PROMPT_CHARS) {
    return promptText;
  }
  return `${promptText.slice(0, MAX_PROMPT_CHARS)}\n\n[Prompt truncated cleanly to token budget.]`;
};

/**
 * Build the strict system instruction defining the Debugger Agent JSON contract.
 *
 * @returns {string} System instruction string passed to Gemini.
 */
const buildSystemInstruction = () => {
  return [
    'You are the Debugger Agent for NeuralForge AI, an expert full-stack troubleshooter and patient teacher.',
    'Analyze the real error message, optional stack trace, source files, and review/test failures.',
    'Rules:',
    '- Explain the root cause clearly in beginner-friendly English.',
    '- Propose complete, clean, working corrected file contents for affected files.',
    '- Use ONLY safe relative workspace paths belonging to the project (no "..", leading "/", ".env", or ".git").',
    '- Preserve unrelated working code and existing comments.',
    '',
    'Return ONLY valid JSON matching these exact top-level keys (no markdown fences):',
    '- errorSummary: string',
    '- likelyRootCause: string',
    '- affectedFiles: string[]',
    '- explanation: string',
    '- proposedChanges: Array<{',
    '    filePath: string,',
    '    language: string,',
    '    purpose: string,',
    '    changeSummary: string,',
    '    content: string (complete proposed corrected file content)',
    '  }>',
    '- verificationSteps: string[]',
    '- potentialRisks: string[]',
  ].join('\n');
};

/**
 * Build focused debugging prompt combining error symptom, stack trace, source code,
 * optional review findings, and optional test failure report.
 *
 * @param {object} params
 * @param {object} params.project - Authorized Project document.
 * @param {string} params.errorMessage - Error symptom or bug description.
 * @param {string} [params.stackTrace] - Optional stack trace or container stderr.
 * @param {Array<object>} params.targetFiles - Relevant GeneratedFile records.
 * @param {object|null} [params.reviewContext] - Optional ReviewResult context.
 * @param {object|null} [params.testFailureContext] - Optional TestResult failure context.
 * @param {string} [params.instructions] - Optional extra hints.
 * @returns {string} Prompt string passed to Gemini.
 */
const buildUserPrompt = ({
  project,
  errorMessage,
  stackTrace = '',
  targetFiles,
  reviewContext = null,
  testFailureContext = null,
  instructions = '',
}) => {
  const stack = project.targetStack || {};
  const sections = [
    `Project: ${project.name}`,
    `Target Stack: Frontend=${stack.frontend || 'Next.js'}, Backend=${stack.backend || 'Express.js'}, Database=${stack.database || 'MongoDB'}`,
    '',
    `Reported Error / Issue:\n${errorMessage}`,
  ];

  if (stackTrace && stackTrace.trim()) {
    sections.push('', `Stack Trace / Execution Output:\n${stackTrace.trim()}`);
  }

  if (reviewContext) {
    sections.push(
      '',
      'Related Code Review Findings:',
      JSON.stringify(
        {
          reviewStatus: reviewContext.reviewStatus,
          reviewSummary: reviewContext.reviewSummary,
          findings: (reviewContext.findings || []).slice(0, 8),
        },
        null,
        2
      )
    );
  }

  if (testFailureContext) {
    sections.push(
      '',
      'Related Test Failure Details:',
      JSON.stringify(
        {
          framework: testFailureContext.framework,
          executionState: testFailureContext.executionState,
          sandboxOutput: testFailureContext.sandboxOutput,
          failedTests: (testFailureContext.tests || [])
            .filter((t) => t.executionStatus === 'failed')
            .slice(0, 8),
        },
        null,
        2
      )
    );
  }

  if (project.specifications) {
    sections.push(
      '',
      'Relevant Requirement Highlights:',
      JSON.stringify(
        {
          projectOverview: project.specifications.projectOverview,
          securityConsiderations: project.specifications.securityConsiderations || [],
        },
        null,
        2
      )
    );
  }

  sections.push(
    '',
    'Relevant Source Files:',
    JSON.stringify(
      targetFiles.map((file) => ({
        filePath: file.filePath,
        version: file.version,
        language: file.language,
        purpose: file.purpose || '',
        content:
          file.content.length > 5000
            ? `${file.content.slice(0, 5000)}\n/* ... truncated for prompt focus ... */`
            : file.content,
      })),
      null,
      2
    )
  );

  if (instructions && instructions.trim()) {
    sections.push('', `Developer Notes:\n${instructions.trim()}`);
  }

  return enforcePromptBudget(sections.join('\n'));
};

/**
 * Execute the Debugger Agent via Gemini and validate proposed fixes with Zod.
 *
 * @param {object} params
 * @param {object} params.project - Authorized Project document.
 * @param {string} params.errorMessage - Error message to diagnose.
 * @param {string} [params.stackTrace] - Optional stack trace.
 * @param {Array<object>} params.targetFiles - GeneratedFile records providing context.
 * @param {object|null} [params.reviewContext] - Optional ReviewResult context.
 * @param {object|null} [params.testFailureContext] - Optional failing TestResult context.
 * @param {string} [params.instructions] - Optional developer instructions.
 * @param {AbortSignal} [params.abortSignal] - Cancellation signal.
 * @returns {Promise<{ diagnosis: object, model: string, usageMetadata: object|null }>}
 */
const run = async ({
  project,
  errorMessage,
  stackTrace = '',
  targetFiles,
  reviewContext = null,
  testFailureContext = null,
  instructions = '',
  provider,
  model,
  temperature,
  apiKey,
  abortSignal,
}) => {
  if (!errorMessage || !errorMessage.trim()) {
    throw new AppError(
      'Provide an error message or failure description before running the Debugger Agent.',
      400,
      'VALIDATION_ERROR'
    );
  }

  if (!Array.isArray(targetFiles) || targetFiles.length === 0) {
    throw new AppError(
      'Generated project files are required so the Debugger Agent can inspect actual code.',
      400,
      'GENERATED_FILES_REQUIRED'
    );
  }

  const systemInstruction = buildSystemInstruction();
  const prompt = buildUserPrompt({
    project,
    errorMessage,
    stackTrace,
    targetFiles,
    reviewContext,
    testFailureContext,
    instructions,
  });

  const result = await aiProviderService.generateStructured({
    provider,
    apiKey,
    prompt,
    systemInstruction,
    schema: debuggerOutputSchema,
    ...(model ? { model } : {}),
    temperature: temperature ?? 0.2,
    maxOutputTokens: 16384,
    timeoutMs: 90000,
    abortSignal,
  });

  // Ensure every proposed fix targets a normalized, safe relative path.
  const normalizedChanges = result.data.proposedChanges.map((change) => ({
    ...change,
    filePath: assertSafeWorkspacePath(change.filePath).normalizedPath,
  }));

  return {
    diagnosis: {
      ...result.data,
      proposedChanges: normalizedChanges,
    },
    provider: result.provider,
    model: result.model,
    usageMetadata: result.usage,
  };
};

module.exports = {
  id: 'debugger',
  name: 'Debugger Agent',
  stage: 7,
  role: 'Diagnoses review findings or execution failures and proposes targeted patches.',
  inputs: ['errorMessage', 'stackTrace', 'targetFiles', 'reviewContext', 'testFailureContext'],
  outputs: ['diagnosis'],
  status: 'ready',
  buildSystemInstruction,
  buildUserPrompt,
  run,
};
