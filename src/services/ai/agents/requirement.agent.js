/**
 * Requirement Analyzer Agent (Stage 1)
 * Converts a user's natural-language software idea into an 18-section structured
 * engineering specification using Google Gemini + Zod schema validation.
 */
const aiProviderService = require('../aiProvider.service');
const AppError = require('../../../utils/AppError');
const {
  analyzeRequirementInputSchema,
  requirementAnalysisOutputSchema,
} = require('../../../validators/requirement.validator');

/**
 * Build the system instruction telling Gemini its role and exact JSON schema rules.
 * Why: Keeping system instructions separate from user input ensures consistent JSON keys
 * and prevents user text from overriding structural formatting rules.
 *
 * @returns {string} System instruction string passed to Gemini.
 */
const buildSystemInstruction = () => {
  return [
    'You are the Requirement Analyzer Agent for NeuralForge AI, an autonomous software engineering platform.',
    'Analyze the user software idea thoroughly and produce a realistic, engineering-grade requirement specification.',
    'Return ONLY valid JSON matching these exact top-level keys (no markdown wrappers, no extra prose):',
    '- projectOverview: string',
    '- problemStatement: string',
    '- mainObjectives: string[]',
    '- targetUsers: Array<{ role: string, description: string }>',
    '- coreFeatures: Array<{ name: string, description: string, priority: "must_have" | "should_have" | "nice_to_have" }>',
    '- functionalRequirements: string[]',
    '- nonFunctionalRequirements: string[]',
    '- recommendedTechStack: { frontend: string, backend: string, database: string, rationale: string }',
    '- frontendRequirements: string[]',
    '- backendRequirements: string[]',
    '- databaseRequirements: string[]',
    '- authenticationRequirements: string[]',
    '- securityConsiderations: string[]',
    '- externalApiIntegrations: string[] (use [] if none are needed)',
    '- potentialChallenges: string[]',
    '- assumptionsAndMissingInfo: string[]',
    '- suggestedDevelopmentPhases: Array<{ phase: string, summary: string }>',
    '- initialMvpScope: string[]',
  ].join('\n');
};

/**
 * Build the user prompt combining the required project idea and any optional hints.
 *
 * @param {object} input - Validated Requirement Analyzer input fields.
 * @returns {string} Formatted prompt string for Gemini.
 */
const buildUserPrompt = (input) => {
  const lines = [
    'Analyze the following software application idea:',
    '',
    `Project Idea:\n${input.projectIdea}`,
  ];

  if (input.applicationType) {
    lines.push('', `Application Type: ${input.applicationType}`);
  }
  if (input.targetPlatform) {
    lines.push(`Target Platform: ${input.targetPlatform}`);
  }
  if (input.preferredStack) {
    lines.push(`Preferred Technology Stack: ${input.preferredStack}`);
  }
  if (input.additionalRequirements) {
    lines.push('', `Additional Requirements:\n${input.additionalRequirements}`);
  }

  return lines.join('\n');
};

/**
 * Execute the Requirement Analyzer Agent against Gemini and validate the structured result.
 *
 * @param {object} rawInput - Request payload containing projectIdea and optional metadata.
 * @returns {Promise<{ analysis: object, model: string, usageMetadata: object|null }>}
 */
const run = async (rawInput) => {
  const { provider, model, temperature, apiKey, ...validationInput } = rawInput || {};
  const parsed = analyzeRequirementInputSchema.safeParse(validationInput);
  if (!parsed.success) {
    throw new AppError(
      'Invalid requirement analyzer input.',
      400,
      'VALIDATION_ERROR',
      parsed.error.flatten().fieldErrors
    );
  }

  const systemInstruction = buildSystemInstruction();
  const prompt = buildUserPrompt(parsed.data);

  const result = await aiProviderService.generateStructured({
    provider,
    apiKey,
    prompt,
    systemInstruction,
    schema: requirementAnalysisOutputSchema,
    ...(model ? { model } : {}),
    temperature: temperature ?? 0.3,
    maxOutputTokens: 8192,
  });

  return {
    analysis: result.data,
    provider: result.provider,
    model: result.model,
    usageMetadata: result.usage,
  };
};

module.exports = {
  id: 'requirement',
  name: 'Requirement Agent',
  stage: 1,
  role: 'Transforms natural language app ideas into structured functional specifications.',
  inputs: [
    'projectIdea',
    'applicationType',
    'targetPlatform',
    'preferredStack',
    'additionalRequirements',
  ],
  outputs: ['requirementAnalysis'],
  status: 'ready',
  buildSystemInstruction,
  buildUserPrompt,
  run,
};
