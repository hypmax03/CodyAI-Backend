/**
 * Architecture Visualizer Validators (Zod)
 * Validates:
 * 1. API inputs for generating, approving, comparing, and restoring architectures.
 * 2. Gemini's structured architecture JSON output, including strict referential integrity
 *    so every relationship and data flow references valid component IDs.
 */
const { z } = require('zod');
const mongoose = require('mongoose');

const COMPONENT_TYPES = [
  'frontend',
  'backend',
  'database',
  'api',
  'authentication',
  'ai-agent',
  'external-service',
  'deployment',
];

/**
 * Validate :id (project ID) and :version (positive integer) route parameters.
 */
const architectureVersionParamSchema = z.object({
  id: z
    .string()
    .trim()
    .refine((value) => mongoose.Types.ObjectId.isValid(value), {
      message: 'Invalid project identifier.',
    }),
  version: z.coerce
    .number()
    .int('Architecture version must be an integer.')
    .min(1, 'Architecture version must be at least 1.'),
});

/**
 * Request body schema for starting/regenerating an Architecture Agent run.
 */
const generateArchitectureSchema = z.object({
  architectureNotes: z
    .string()
    .trim()
    .max(1500, 'Architecture instructions cannot exceed 1500 characters.')
    .optional()
    .default(''),
  includeGeneratedFiles: z.boolean().optional().default(true),
});

/**
 * Request body schema for approving an architecture version.
 * Requires confirmReplaceApproved=true when an approved version already exists.
 */
const approveArchitectureSchema = z.object({
  version: z.coerce
    .number()
    .int('Version must be an integer.')
    .min(1, 'Version must be at least 1.'),
  confirmReplaceApproved: z.boolean().optional().default(false),
});

/**
 * Request body schema for restoring an older architecture version into a safe new draft.
 */
const restoreArchitectureSchema = z.object({
  targetVersion: z.coerce
    .number()
    .int('Target version must be an integer.')
    .min(1, 'Target version must be at least 1.'),
  confirmRestore: z.literal(true, {
    errorMap: () => ({
      message: 'Explicit confirmation is required before restoring an architecture version.',
    }),
  }),
});

/**
 * Query schema for comparing two architecture versions side-by-side.
 */
const compareArchitectureQuerySchema = z.object({
  baseVersion: z.coerce.number().int().min(1),
  targetVersion: z.coerce.number().int().min(1),
});

/**
 * Schema for one architecture system component node.
 */
const architectureComponentSchema = z.object({
  id: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(120),
  type: z.enum(COMPONENT_TYPES),
  description: z.string().trim().min(3).max(800),
  technology: z.string().trim().min(1).max(120),
  responsibilities: z.array(z.string().trim().min(1)).min(1),
});

/**
 * Schema for a directed relationship edge between two architecture components.
 */
const architectureRelationshipSchema = z.object({
  id: z.string().trim().min(1).max(80),
  sourceComponentId: z.string().trim().min(1).max(80),
  targetComponentId: z.string().trim().min(1).max(80),
  relationshipType: z.string().trim().min(1).max(80),
  description: z.string().trim().min(2).max(500),
  communicationMethod: z.string().trim().max(120).optional().default(''),
});

/**
 * Schema for a documented runtime data flow path across components.
 */
const architectureDataFlowSchema = z.object({
  fromComponentId: z.string().trim().min(1).max(80),
  toComponentId: z.string().trim().min(1).max(80),
  dataTransferred: z.string().trim().min(1).max(300),
  communicationMethod: z.string().trim().min(1).max(120),
  explanation: z.string().trim().min(3).max(500),
});

/**
 * Complete Gemini Architecture Agent output contract with referential-integrity validation.
 * Why: Unvalidated edge/flow IDs break graph rendering; superRefine rejects broken links early.
 */
const architectureOutputSchema = z
  .object({
    architectureTitle: z.string().trim().min(3).max(180),
    architectureDescription: z.string().trim().min(10).max(2000),
    architectureStyle: z.string().trim().min(2).max(120),
    generationSummary: z.string().trim().min(10).max(2000),
    technologyStack: z.object({
      frontend: z.string().trim().min(1).max(160),
      backend: z.string().trim().min(1).max(160),
      database: z.string().trim().min(1).max(160),
      infrastructure: z.string().trim().max(200).optional().default(''),
    }),
    designDecisions: z.array(z.string().trim().min(1)).min(1),
    components: z.array(architectureComponentSchema).min(2).max(30),
    relationships: z.array(architectureRelationshipSchema).min(1).max(60),
    dataFlows: z.array(architectureDataFlowSchema).min(1).max(40),
    securityConsiderations: z.array(z.string().trim().min(1)).min(1),
    scalabilityConsiderations: z.array(z.string().trim().min(1)).min(1),
    potentialBottlenecks: z.array(z.string().trim().min(1)).default([]),
    technicalRisks: z.array(z.string().trim().min(1)).min(1),
    architectureRecommendations: z.array(z.string().trim().min(1)).min(1),
  })
  .superRefine((data, ctx) => {
    const componentIds = new Set();

    data.components.forEach((component, idx) => {
      if (componentIds.has(component.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['components', idx, 'id'],
          message: `Duplicate component ID "${component.id}".`,
        });
      }
      componentIds.add(component.id);
    });

    const relationshipIds = new Set();
    data.relationships.forEach((rel, idx) => {
      if (relationshipIds.has(rel.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['relationships', idx, 'id'],
          message: `Duplicate relationship ID "${rel.id}".`,
        });
      }
      relationshipIds.add(rel.id);

      if (!componentIds.has(rel.sourceComponentId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['relationships', idx, 'sourceComponentId'],
          message: `Relationship "${rel.id}" references unknown sourceComponentId "${rel.sourceComponentId}".`,
        });
      }

      if (!componentIds.has(rel.targetComponentId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['relationships', idx, 'targetComponentId'],
          message: `Relationship "${rel.id}" references unknown targetComponentId "${rel.targetComponentId}".`,
        });
      }
    });

    data.dataFlows.forEach((flow, idx) => {
      if (!componentIds.has(flow.fromComponentId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['dataFlows', idx, 'fromComponentId'],
          message: `Data flow references unknown fromComponentId "${flow.fromComponentId}".`,
        });
      }

      if (!componentIds.has(flow.toComponentId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['dataFlows', idx, 'toComponentId'],
          message: `Data flow references unknown toComponentId "${flow.toComponentId}".`,
        });
      }
    });
  });

module.exports = {
  COMPONENT_TYPES,
  architectureVersionParamSchema,
  generateArchitectureSchema,
  approveArchitectureSchema,
  restoreArchitectureSchema,
  compareArchitectureQuerySchema,
  architectureComponentSchema,
  architectureRelationshipSchema,
  architectureDataFlowSchema,
  architectureOutputSchema,
};
