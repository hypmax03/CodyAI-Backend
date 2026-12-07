/**
 * Requirement Analyzer Input & Output Validators (Zod)
 * Enforces strict structure on:
 * 1. User requests entering POST /api/agents/requirement/analyze.
 * 2. Structured 18-section JSON responses returned by Gemini.
 * 3. Approved specifications saved into MongoDB via POST /api/agents/requirement/project/:id/approve.
 */
const { z } = require('zod');
const mongoose = require('mongoose');

/**
 * Helper validating optional MongoDB ObjectId strings cleanly.
 */
const objectIdSchema = z
  .string()
  .trim()
  .refine((value) => mongoose.Types.ObjectId.isValid(value), {
    message: 'Invalid MongoDB identifier.',
  });

/**
 * Validates input submitted by the user to the Requirement Analyzer.
 * Only projectIdea is required so users can submit a simple natural-language description.
 */
const analyzeRequirementInputSchema = z.object({
  projectId: objectIdSchema.optional(),
  projectIdea: z
    .string({ required_error: 'Project idea description is required.' })
    .trim()
    .min(15, 'Describe your project idea in at least 15 characters.')
    .max(4000, 'Project idea cannot exceed 4000 characters.'),
  applicationType: z.string().trim().max(100).optional().default(''),
  targetPlatform: z.string().trim().max(100).optional().default(''),
  preferredStack: z.string().trim().max(200).optional().default(''),
  additionalRequirements: z.string().trim().max(2000).optional().default(''),
});

const targetUserSchema = z.object({
  role: z.string().trim().min(1),
  description: z.string().trim().min(1),
});

const coreFeatureSchema = z.object({
  name: z.string().trim().min(1),
  description: z.string().trim().min(1),
  priority: z.enum(['must_have', 'should_have', 'nice_to_have']),
});

const developmentPhaseSchema = z.object({
  phase: z.string().trim().min(1),
  summary: z.string().trim().min(1),
});

/**
 * Validates all 18 structured requirement sections produced by Gemini.
 * If Gemini omits a section or returns the wrong data type, Zod rejects it immediately.
 */
const requirementAnalysisOutputSchema = z.object({
  projectOverview: z.string().trim().min(1),
  problemStatement: z.string().trim().min(1),
  mainObjectives: z.array(z.string().trim().min(1)).min(1),
  targetUsers: z.array(targetUserSchema).min(1),
  coreFeatures: z.array(coreFeatureSchema).min(1),
  functionalRequirements: z.array(z.string().trim().min(1)).min(1),
  nonFunctionalRequirements: z.array(z.string().trim().min(1)).min(1),
  recommendedTechStack: z.object({
    frontend: z.string().trim().min(1),
    backend: z.string().trim().min(1),
    database: z.string().trim().min(1),
    rationale: z.string().trim().min(1),
  }),
  frontendRequirements: z.array(z.string().trim().min(1)).min(1),
  backendRequirements: z.array(z.string().trim().min(1)).min(1),
  databaseRequirements: z.array(z.string().trim().min(1)).min(1),
  authenticationRequirements: z.array(z.string().trim().min(1)).min(1),
  securityConsiderations: z.array(z.string().trim().min(1)).min(1),
  externalApiIntegrations: z.array(z.string().trim().min(1)),
  potentialChallenges: z.array(z.string().trim().min(1)).min(1),
  assumptionsAndMissingInfo: z.array(z.string().trim().min(1)).min(1),
  suggestedDevelopmentPhases: z.array(developmentPhaseSchema).min(1),
  initialMvpScope: z.array(z.string().trim().min(1)).min(1),
});

/**
 * Validates the payload sent when a user reviews and approves specifications for a project.
 */
const approveRequirementSchema = z.object({
  runId: objectIdSchema.optional(),
  analysis: requirementAnalysisOutputSchema,
});

module.exports = {
  analyzeRequirementInputSchema,
  requirementAnalysisOutputSchema,
  approveRequirementSchema,
};
