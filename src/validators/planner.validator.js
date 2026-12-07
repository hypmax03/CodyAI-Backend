/**
 * Planner Agent & Orchestration Validators (Zod)
 * Validates:
 * 1. Requests to start a planning run for a project.
 * 2. :runId route parameters.
 * 3. The structured development plan JSON returned by Gemini.
 */
const { z } = require('zod');
const mongoose = require('mongoose');

/**
 * Validates MongoDB ObjectId strings for orchestration run parameters.
 */
const runIdParamSchema = z.object({
  runId: z
    .string()
    .trim()
    .refine((value) => mongoose.Types.ObjectId.isValid(value), {
      message: 'Invalid orchestration run identifier.',
    }),
});

/**
 * Optional settings a user can supply when starting a Planner Agent run.
 */
const startPlanRunSchema = z.object({
  planningNotes: z
    .string()
    .trim()
    .max(1000, 'Planning notes cannot exceed 1000 characters.')
    .optional()
    .default(''),
});

/**
 * Schema for an individual engineering task generated inside a development phase.
 */
const planTaskSchema = z.object({
  taskId: z.string().trim().min(1),
  title: z.string().trim().min(1),
  description: z.string().trim().min(1),
  priority: z.enum(['low', 'medium', 'high', 'critical']),
  complexity: z.enum(['low', 'medium', 'high']),
  dependencies: z.array(z.string().trim().min(1)),
  acceptanceCriteria: z.array(z.string().trim().min(1)).min(1),
  estimatedEffort: z.string().trim().min(1),
});

/**
 * Schema for a development phase grouping ordered tasks.
 */
const developmentPhaseSchema = z.object({
  phaseId: z.string().trim().min(1),
  phaseName: z.string().trim().min(1),
  goal: z.string().trim().min(1),
  tasks: z.array(planTaskSchema).min(1),
});

/**
 * Complete structured output schema expected from the Planner Agent.
 * Guarantees every phase, task priority, complexity, dependency, and acceptance criterion
 * matches the exact shape needed by MongoDB and the frontend AI Workspace.
 */
const plannerOutputSchema = z.object({
  projectOverview: z.string().trim().min(1),
  overallSummary: z.string().trim().min(1),
  developmentPhases: z.array(developmentPhaseSchema).min(1),
  recommendedImplementationOrder: z.array(z.string().trim().min(1)).min(1),
  technicalRisks: z.array(z.string().trim().min(1)).min(1),
  assumptionsAndMissingInfo: z.array(z.string().trim().min(1)),
});

module.exports = {
  runIdParamSchema,
  startPlanRunSchema,
  planTaskSchema,
  developmentPhaseSchema,
  plannerOutputSchema,
};
