/**
 * Planner Agent (Stage 2)
 * Transforms a project's approved Requirement Analysis into a phased, dependency-aware
 * software development plan with tasks, priorities, complexity, acceptance criteria, and risks.
 */
const aiProviderService = require('../aiProvider.service');
const AppError = require('../../../utils/AppError');
const { plannerOutputSchema } = require('../../../validators/planner.validator');

/**
 * Build the system instruction defining the Planner Agent's role and strict JSON contract.
 * Why: Separating system rules from project context keeps task IDs, enums, and JSON keys
 * consistent across every project.
 *
 * @returns {string} System instruction passed to Gemini.
 */
const buildSystemInstruction = () => {
  return [
    'You are the Planner Agent for NeuralForge AI, an autonomous software engineering platform.',
    'Analyze the approved software requirements and produce a practical, ordered development plan.',
    'Return ONLY valid JSON matching these exact top-level keys (no markdown wrappers, no extra text):',
    '- projectOverview: string',
    '- overallSummary: string',
    '- developmentPhases: Array<{',
    '    phaseId: string (e.g., "PHASE-1"),',
    '    phaseName: string,',
    '    goal: string,',
    '    tasks: Array<{',
    '      taskId: string (e.g., "TASK-1.1"),',
    '      title: string,',
    '      description: string,',
    '      priority: "low" | "medium" | "high" | "critical",',
    '      complexity: "low" | "medium" | "high",',
    '      dependencies: string[] (array of prerequisite taskIds, or [] if none),',
    '      acceptanceCriteria: string[] (at least 1 clear verification criterion),',
    '      estimatedEffort: string (e.g., "2-4 hours" or "1 day")',
    '    }>',
    '  }>',
    '- recommendedImplementationOrder: string[] (ordered list of taskIds or phase steps)',
    '- technicalRisks: string[]',
    '- assumptionsAndMissingInfo: string[]',
  ].join('\n');
};

/**
 * Build the user prompt passed to Gemini from the project record and approved specifications.
 *
 * @param {object} params
 * @param {object} params.project - Project document (name, description, targetStack).
 * @param {object} params.specifications - Approved 18-section requirement analysis.
 * @param {string} [params.planningNotes] - Optional focus instructions from the user.
 * @returns {string} Formatted prompt string for Gemini.
 */
const buildUserPrompt = ({ project, specifications, planningNotes }) => {
  const stack = project.targetStack || {};
  const sections = [
    `Project Name: ${project.name}`,
    `Project Description: ${project.description}`,
    `Target Stack: Frontend=${stack.frontend || 'Next.js'}, Backend=${stack.backend || 'Express.js'}, Database=${stack.database || 'MongoDB'}`,
    '',
    'Approved Requirement Analysis:',
    JSON.stringify(
      {
        projectOverview: specifications.projectOverview,
        problemStatement: specifications.problemStatement,
        mainObjectives: specifications.mainObjectives,
        coreFeatures: specifications.coreFeatures,
        functionalRequirements: specifications.functionalRequirements,
        nonFunctionalRequirements: specifications.nonFunctionalRequirements,
        recommendedTechStack: specifications.recommendedTechStack,
        authenticationRequirements: specifications.authenticationRequirements,
        securityConsiderations: specifications.securityConsiderations,
        initialMvpScope: specifications.initialMvpScope,
        potentialChallenges: specifications.potentialChallenges,
        assumptionsAndMissingInfo: specifications.assumptionsAndMissingInfo,
      },
      null,
      2
    ),
  ];

  if (planningNotes && planningNotes.trim()) {
    sections.push('', `Additional Planning Instructions:\n${planningNotes.trim()}`);
  }

  return sections.join('\n');
};

/**
 * Execute the Planner Agent via Gemini and validate the structured plan with Zod.
 *
 * @param {object} params
 * @param {object} params.project - Authorized Project document.
 * @param {object} params.specifications - Approved requirement analysis from Project.specifications.
 * @param {string} [params.planningNotes] - Optional user planning constraints.
 * @param {AbortSignal} [params.abortSignal] - Optional cancellation signal from the orchestrator.
 * @returns {Promise<{ plan: object, model: string, usageMetadata: object|null }>}
 */
const run = async ({
  project,
  specifications,
  planningNotes = '',
  provider,
  model,
  temperature,
  apiKey,
  abortSignal,
}) => {
  if (!specifications || typeof specifications !== 'object') {
    throw new AppError(
      'Approved project requirements are needed before running the Planner Agent.',
      400,
      'SPECIFICATIONS_REQUIRED'
    );
  }

  const systemInstruction = buildSystemInstruction();
  const prompt = buildUserPrompt({ project, specifications, planningNotes });

  const result = await aiProviderService.generateStructured({
    provider,
    apiKey,
    prompt,
    systemInstruction,
    schema: plannerOutputSchema,
    ...(model ? { model } : {}),
    temperature: temperature ?? 0.25,
    maxOutputTokens: 8192,
    abortSignal,
  });

  return {
    plan: result.data,
    provider: result.provider,
    model: result.model,
    usageMetadata: result.usage,
  };
};

module.exports = {
  id: 'planner',
  name: 'Planner Agent',
  stage: 2,
  role: 'Creates phased development plans, milestones, and ordered engineering tasks.',
  inputs: ['project', 'specifications', 'planningNotes'],
  outputs: ['developmentPlan'],
  status: 'ready',
  buildSystemInstruction,
  buildUserPrompt,
  run,
};
