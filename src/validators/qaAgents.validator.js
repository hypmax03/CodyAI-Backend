/**
 * QA Agents & Sandbox Execution Validators (Zod)
 * Validates inputs and Gemini structured JSON outputs for:
 * 1. Reviewer Agent (Stage 6)
 * 2. Debugger Agent (Stage 7)
 * 3. Testing Agent (Stage 8) & Isolated Docker Sandbox execution confirmation
 */
const { z } = require('zod');
const mongoose = require('mongoose');
const { safeFilePathSchema } = require('./developer.validator');

const optionalObjectIdSchema = z
  .string()
  .trim()
  .refine((val) => mongoose.Types.ObjectId.isValid(val), {
    message: 'Invalid MongoDB identifier.',
  })
  .optional();

/**
 * Input payload for starting a Reviewer Agent run.
 */
const startReviewSchema = z.object({
  taskId: z.string().trim().max(60).optional(),
  filePaths: z.array(safeFilePathSchema).max(12).optional().default([]),
  instructions: z.string().trim().max(1500).optional().default(''),
});

/**
 * Individual structured code review finding returned by Gemini.
 */
const reviewFindingOutputSchema = z.object({
  findingId: z.string().trim().min(1).max(60),
  severity: z.enum(['critical', 'high', 'medium', 'low', 'informational']),
  category: z.string().trim().min(2).max(80),
  filePath: safeFilePathSchema,
  location: z.string().trim().max(120).optional().default(''),
  description: z.string().trim().min(5).max(1000),
  whyItMatters: z.string().trim().min(5).max(800),
  suggestedFix: z.string().trim().min(5).max(1200),
  confidenceLevel: z.enum(['high', 'medium', 'low']),
});

/**
 * Complete Zod schema validating Reviewer Agent output from Gemini.
 */
const reviewerOutputSchema = z.object({
  reviewSummary: z.string().trim().min(10).max(2500),
  reviewStatus: z.enum(['passed', 'changes_requested', 'critical_issues']),
  findings: z.array(reviewFindingOutputSchema).max(40),
  positiveObservations: z.array(z.string().trim().min(1)).default([]),
  failedAcceptanceCriteria: z.array(z.string().trim().min(1)).default([]),
  recommendedNextActions: z.array(z.string().trim().min(1)).min(1),
});

/**
 * Input payload for starting a Debugger Agent analysis run.
 */
const startDebugSchema = z.object({
  errorMessage: z
    .string({ required_error: 'Error message or symptom description is required.' })
    .trim()
    .min(3, 'Error description must be at least 3 characters.')
    .max(8000, 'Error message cannot exceed 8000 characters.'),
  stackTrace: z.string().trim().max(12000).optional().default(''),
  filePaths: z.array(safeFilePathSchema).max(10).optional().default([]),
  reviewId: optionalObjectIdSchema,
  testResultId: optionalObjectIdSchema,
  instructions: z.string().trim().max(1500).optional().default(''),
});

/**
 * Proposed file patch returned by Gemini's Debugger Agent (never written automatically).
 */
const debuggerProposedChangeSchema = z.object({
  filePath: safeFilePathSchema,
  language: z.string().trim().min(1).max(40),
  purpose: z.string().trim().min(3).max(500),
  changeSummary: z.string().trim().min(5).max(1000),
  content: z.string().min(1, 'Proposed file content cannot be empty.').max(200000),
});

/**
 * Complete Zod schema validating Debugger Agent diagnosis and proposed fixes.
 */
const debuggerOutputSchema = z.object({
  errorSummary: z.string().trim().min(5).max(1500),
  likelyRootCause: z.string().trim().min(5).max(2000),
  affectedFiles: z.array(safeFilePathSchema).min(1).max(15),
  explanation: z.string().trim().min(10).max(3000),
  proposedChanges: z.array(debuggerProposedChangeSchema).min(1).max(10),
  verificationSteps: z.array(z.string().trim().min(1)).min(1),
  potentialRisks: z.array(z.string().trim().min(1)).default([]),
});

/**
 * Input payload for starting a Testing Agent test generation run.
 */
const startTestGenSchema = z.object({
  taskId: z.string().trim().max(60).optional(),
  filePaths: z.array(safeFilePathSchema).max(12).optional().default([]),
  instructions: z.string().trim().max(1500).optional().default(''),
});

const TEST_CATEGORIES = [
  'unit',
  'integration',
  'api',
  'component',
  'validation',
  'error_handling',
  'security',
];

/**
 * Complete Zod schema validating Testing Agent generated test suites.
 */
const testingGenOutputSchema = z.object({
  generationSummary: z.string().trim().min(10).max(2500),
  framework: z.string().trim().min(2).max(60),
  testFiles: z
    .array(
      z.object({
        filePath: safeFilePathSchema,
        fileName: z.string().trim().min(1).max(120),
        language: z.string().trim().min(1).max(40),
        content: z.string().min(1).max(200000),
        purpose: z.string().trim().min(3).max(500),
        dependencies: z.array(z.string().trim().min(1)).default([]),
        relatedTaskId: z.string().trim().max(60).optional().default(''),
      })
    )
    .min(1)
    .max(10),
  tests: z
    .array(
      z.object({
        testName: z.string().trim().min(2).max(200),
        description: z.string().trim().min(5).max(800),
        relatedTaskId: z.string().trim().max(60).optional().default(''),
        testFilePath: safeFilePathSchema,
        category: z.enum(TEST_CATEGORIES),
        expectedBehavior: z.string().trim().min(5).max(800),
      })
    )
    .min(1)
    .max(40),
  recommendedRunNotes: z.array(z.string().trim().min(1)).default([]),
});

/**
 * Request body schema for executing tests inside the isolated Docker sandbox.
 * Strictly requires confirmSandboxExecution: true so tests never run unapproved.
 */
const executeSandboxTestsSchema = z.object({
  testResultId: z
    .string({ required_error: 'A testResultId is required.' })
    .trim()
    .refine((val) => mongoose.Types.ObjectId.isValid(val), {
      message: 'Invalid testResultId.',
    }),
  confirmSandboxExecution: z.literal(true, {
    errorMap: () => ({
      message: 'Explicit user confirmation is required before executing tests in the Docker sandbox.',
    }),
  }),
});

module.exports = {
  TEST_CATEGORIES,
  startReviewSchema,
  reviewerOutputSchema,
  startDebugSchema,
  debuggerOutputSchema,
  startTestGenSchema,
  testingGenOutputSchema,
  executeSandboxTestsSchema,
};
