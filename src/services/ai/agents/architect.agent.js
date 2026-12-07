/**
 * Architect Agent (Stage 3)
 * Transforms a project's approved requirements, target stack, development plan,
 * and optional existing generated files into a validated, component-graph architecture
 * via Google Gemini and Zod referential-integrity validation.
 */
const aiProviderService = require('../aiProvider.service');
const AppError = require('../../../utils/AppError');
const {
  COMPONENT_TYPES,
  architectureOutputSchema,
} = require('../../../validators/architecture.validator');

const MAX_PROMPT_CHARS = 44000;

/**
 * Condense a project's development plan into phase goals and task titles so the
 * Architect Agent sees system modules without wasting prompt tokens.
 *
 * @param {object} developmentPlan - Saved plan from Project.developmentPlan.
 * @returns {object} Compact summary of phases and tasks.
 */
const summarizeDevelopmentPlan = (developmentPlan) => ({
  overallSummary: developmentPlan.overallSummary || '',
  phases: Array.isArray(developmentPlan.developmentPhases)
    ? developmentPlan.developmentPhases.map((phase) => ({
        phaseId: phase.phaseId,
        phaseName: phase.phaseName,
        goal: phase.goal,
        tasks: Array.isArray(phase.tasks)
          ? phase.tasks.map((t) => ({
              taskId: t.taskId,
              title: t.title,
              dependencies: t.dependencies || [],
            }))
          : [],
      }))
    : [],
});

/**
 * Keep assembled user prompts inside Gemini validator limits cleanly.
 *
 * @param {string} promptText - Assembled prompt string.
 * @returns {string} Prompt capped cleanly within MAX_PROMPT_CHARS.
 */
const enforcePromptBudget = (promptText) => {
  if (promptText.length <= MAX_PROMPT_CHARS) {
    return promptText;
  }
  return `${promptText.slice(0, MAX_PROMPT_CHARS)}\n\n[Context truncated to fit token budget.]`;
};

/**
 * Build the strict system instruction defining the Architect Agent JSON contract.
 * Why: Guarantees Gemini produces only allowed component types, matching IDs across
 * components/relationships/dataFlows, and practical security & scalability insights.
 *
 * @returns {string} System instruction string passed to Gemini.
 */
const buildSystemInstruction = () => {
  return [
    'You are the Architect Agent for NeuralForge AI, an autonomous software engineering platform.',
    'Design a practical, clear, modular software architecture tailored strictly to the given project requirements and plan.',
    `Allowed component types ONLY: ${COMPONENT_TYPES.join(', ')}.`,
    'Important Referential Integrity Rules:',
    '- Every component must have a unique kebab-case id (e.g., "nextjs-web", "express-api", "mongodb-core", "jwt-auth").',
    '- Every relationship sourceComponentId and targetComponentId MUST exactly match one of the component ids in components[].',
    '- Every dataFlow fromComponentId and toComponentId MUST exactly match one of the component ids in components[].',
    '- Keep the graph clear and focused (typically 6 to 14 well-chosen components covering frontend, API/backend, auth, database, AI/external integrations, and deployment where relevant).',
    '',
    'Return ONLY valid JSON matching these exact top-level keys (no markdown fences, no commentary):',
    '- architectureTitle: string',
    '- architectureDescription: string',
    '- architectureStyle: string (e.g., "Modular Full-Stack Web Architecture")',
    '- generationSummary: string',
    '- technologyStack: { frontend: string, backend: string, database: string, infrastructure: string }',
    '- designDecisions: string[]',
    '- components: Array<{ id, name, type, description, technology, responsibilities: string[] }>',
    '- relationships: Array<{ id, sourceComponentId, targetComponentId, relationshipType, description, communicationMethod }>',
    '- dataFlows: Array<{ fromComponentId, toComponentId, dataTransferred, communicationMethod, explanation }>',
    '- securityConsiderations: string[]',
    '- scalabilityConsiderations: string[]',
    '- potentialBottlenecks: string[]',
    '- technicalRisks: string[]',
    '- architectureRecommendations: string[]',
  ].join('\n');
};

/**
 * Build the focused user prompt combining project specs, target stack, development plan,
 * and optional generated workspace files.
 *
 * @param {object} params
 * @param {object} params.project - Project document.
 * @param {object} params.specifications - Approved requirement specifications.
 * @param {object} params.developmentPlan - Generated development plan.
 * @param {Array<{ filePath: string, language: string, purpose?: string }>} [params.existingFilesSummary] - Existing files in Code Studio.
 * @param {string} [params.architectureNotes] - Optional user instructions.
 * @returns {string} Formatted prompt string for Gemini.
 */
const buildUserPrompt = ({
  project,
  specifications,
  developmentPlan,
  existingFilesSummary = [],
  architectureNotes = '',
}) => {
  const stack = project.targetStack || {};
  const sections = [
    `Project Name: ${project.name}`,
    `Project Description: ${project.description}`,
    `Target Stack: Frontend=${stack.frontend || 'Next.js'}, Backend=${stack.backend || 'Express.js'}, Database=${stack.database || 'MongoDB'}`,
    '',
    'Approved Requirements & Security Context:',
    JSON.stringify(
      {
        projectOverview: specifications.projectOverview,
        mainObjectives: specifications.mainObjectives,
        coreFeatures: specifications.coreFeatures,
        functionalRequirements: specifications.functionalRequirements,
        nonFunctionalRequirements: specifications.nonFunctionalRequirements,
        recommendedTechStack: specifications.recommendedTechStack,
        frontendRequirements: specifications.frontendRequirements,
        backendRequirements: specifications.backendRequirements,
        databaseRequirements: specifications.databaseRequirements,
        authenticationRequirements: specifications.authenticationRequirements,
        securityConsiderations: specifications.securityConsiderations,
        externalApiIntegrations: specifications.externalApiIntegrations,
      },
      null,
      2
    ),
    '',
    'Development Plan Summary:',
    JSON.stringify(summarizeDevelopmentPlan(developmentPlan), null, 2),
  ];

  if (existingFilesSummary.length > 0) {
    sections.push(
      '',
      'Existing Generated Workspace Files:',
      JSON.stringify(existingFilesSummary.slice(0, 20), null, 2)
    );
  }

  if (architectureNotes && architectureNotes.trim()) {
    sections.push('', `Additional Architecture Instructions:\n${architectureNotes.trim()}`);
  }

  return enforcePromptBudget(sections.join('\n'));
};

/**
 * Execute the Architect Agent against Gemini and validate components/relationships/flows via Zod.
 *
 * @param {object} params
 * @param {object} params.project - Authorized Project document.
 * @param {object} params.specifications - Approved Project.specifications.
 * @param {object} params.developmentPlan - Saved Project.developmentPlan.
 * @param {Array<object>} [params.existingFilesSummary] - Summary of generated files in workspace.
 * @param {string} [params.architectureNotes] - Optional user constraints.
 * @param {AbortSignal} [params.abortSignal] - Cancellation signal from orchestrator.
 * @returns {Promise<{ architecture: object, model: string, usageMetadata: object|null }>}
 */
const run = async ({
  project,
  specifications,
  developmentPlan,
  existingFilesSummary = [],
  architectureNotes = '',
  provider,
  model,
  temperature,
  apiKey,
  abortSignal,
}) => {
  if (!specifications || typeof specifications !== 'object') {
    throw new AppError(
      'Approve project requirements before generating system architecture.',
      400,
      'SPECIFICATIONS_REQUIRED'
    );
  }

  if (!developmentPlan || typeof developmentPlan !== 'object') {
    throw new AppError(
      'Generate a development plan before running the Architect Agent.',
      400,
      'DEVELOPMENT_PLAN_REQUIRED'
    );
  }

  const systemInstruction = buildSystemInstruction();
  const prompt = buildUserPrompt({
    project,
    specifications,
    developmentPlan,
    existingFilesSummary,
    architectureNotes,
  });

  const result = await aiProviderService.generateStructured({
    provider,
    apiKey,
    prompt,
    systemInstruction,
    schema: architectureOutputSchema,
    ...(model ? { model } : {}),
    temperature: temperature ?? 0.25,
    maxOutputTokens: 16384,
    timeoutMs: 90000,
    abortSignal,
  });

  return {
    architecture: result.data,
    provider: result.provider,
    model: result.model,
    usageMetadata: result.usage,
  };
};

module.exports = {
  id: 'architect',
  name: 'Architect Agent',
  stage: 3,
  role: 'Designs modular directory structure, API endpoints, and service boundaries.',
  inputs: ['project', 'specifications', 'developmentPlan', 'existingFilesSummary'],
  outputs: ['architecture'],
  status: 'ready',
  buildSystemInstruction,
  buildUserPrompt,
  run,
};
